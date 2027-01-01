import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createPushSender } from '../../src/delivery/channels/push.js';
import type { UserRateLimiter } from '../../src/delivery/rate-limit.js';
import { DeliveryError } from '../../src/delivery/errors.js';
import type { DeliveryJob } from '../../src/delivery/types.js';
import type {
  PushMessage,
  PushProvider,
  PushTicket,
} from '../../src/infrastructure/push/provider.js';
import { testConfig } from '../fixtures/config.js';
import { BUYER, SELLER } from '../fixtures/events.js';
import { samples } from '../fixtures/notification-samples.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;
const MINUTE = 60_000;

let pg: TestPostgres;

beforeAll(async () => {
  pg = await startPostgres();
});

afterAll(async () => {
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  await pg.sql`TRUNCATE notifications, push_tokens, notification_preferences, notification_settings CASCADE`;
});

async function addPhone(name: string, options: { userId?: string; active?: boolean } = {}) {
  const [row] = await pg.sql<{ id: string }[]>`
    INSERT INTO push_tokens (user_id, installation_id, expo_token, platform, is_active)
    VALUES (${options.userId ?? SELLER}, ${`install-${name}`}, ${`ExponentPushToken[${name}]`},
            'ios', ${options.active ?? true})
    RETURNING id
  `;

  return row!.id;
}

// A trade.sold notification for the seller, with its push delivery.
async function seedJob(occurredAt = new Date(), category = 'trading'): Promise<DeliveryJob> {
  const [notification] = await pg.sql<{ id: string }[]>`
    INSERT INTO notifications (user_id, type, category, title, body, data, source_event_id, dedupe_key, occurred_at)
    VALUES (${SELLER}, 'trade.sold', ${category}, 'Energy sold', 'body',
            ${pg.sql.json(samples['trade.sold'] as postgres.JSONValue)}, 'evt', gen_random_uuid()::text,
            ${occurredAt})
    RETURNING id
  `;
  const [delivery] = await pg.sql<{ id: string }[]>`
    INSERT INTO notification_deliveries (notification_id, user_id, channel, status, priority)
    VALUES (${notification!.id}, ${SELLER}, 'push', 'processing', 50)
    RETURNING id
  `;

  return {
    id: delivery!.id,
    notificationId: notification!.id,
    userId: SELLER,
    channel: 'push',
    priority: 50,
    attempts: 1,
  };
}

const limiter = (allowed: boolean) => ({
  check: vi.fn<UserRateLimiter['check']>(async () =>
    allowed ? { allowed: true } : { allowed: false, window: 'minute', resetAt: new Date() },
  ),
});

const hhmm = (minutesFromNow: number) =>
  new Date(Date.now() + minutesFromNow * MINUTE).toISOString().slice(11, 16); // UTC '22:00'

// Quiet time right now, in UTC, ending after the given minutes.
async function quietFor(minutes: number) {
  await pg.sql`
    INSERT INTO notification_settings (user_id, time_zone, quiet_hours_from, quiet_hours_to)
    VALUES (${SELLER}, 'UTC', ${hhmm(-60)}, ${hhmm(minutes)})
  `;
}

const ok = (id: string): PushTicket => ({ status: 'ok', id });
const failed = (error: string): PushTicket => ({
  status: 'error',
  message: `${error} message`,
  error,
});

function setup(
  answer: (messages: PushMessage[]) => PushTicket[] | Promise<PushTicket[]>,
  rateLimiter?: Pick<UserRateLimiter, 'check'>,
) {
  const sent: PushMessage[][] = [];
  const provider: PushProvider = {
    send: vi.fn<PushProvider['send']>(async (messages) => {
      sent.push(messages);
      return answer(messages);
    }),
    getReceipts: vi.fn<PushProvider['getReceipts']>(),
  };
  const errorLog = vi.spyOn(log, 'error');
  const sender = createPushSender({
    db: () => pg.sql,
    provider,
    log,
    ...(rateLimiter && { rateLimiter }),
  });

  return { sender, sent, provider, errorLog };
}

async function phones() {
  return pg.sql`SELECT expo_token AS "expoToken", is_active AS "isActive" FROM push_tokens ORDER BY expo_token`;
}

async function pendingReceipts() {
  return pg.sql<{ ticketId: string; pushTokenId: string; minutesLater: number }[]>`
    SELECT ticket_id AS "ticketId", push_token_id AS "pushTokenId",
           round(extract(epoch FROM check_after - now()) / 60)::int AS "minutesLater"
    FROM push_receipts_pending
    ORDER BY ticket_id
  `;
}

describe('push sender (real PostgreSQL)', () => {
  it('sends one message per active phone and saves the tickets for the receipt check', async () => {
    const iphone = await addPhone('iphone');
    const android = await addPhone('android');
    await addPhone('old', { active: false }); // logged out
    await addPhone('ravi', { userId: BUYER }); // someone else's phone
    const job = await seedJob();
    const { sender, sent } = setup((messages) => messages.map((_, n) => ok(`ticket-${n}`)));

    await expect(sender.send(job)).resolves.toEqual({ providerMessageId: 'ticket-0' });

    expect(sent).toHaveLength(1);
    expect(sent[0]!.map((message) => message.to).toSorted()).toEqual([
      'ExponentPushToken[android]',
      'ExponentPushToken[iphone]',
    ]);
    expect(sent[0]![0]).toMatchObject({
      title: 'Energy sold',
      data: { url: 'gridx://trades/101' },
      channelId: 'trading',
      priority: 'high',
      collapseId: 'order:7',
    });
    expect(
      (await pendingReceipts()).map((r) => [r.pushTokenId, r.minutesLater]).toSorted(),
    ).toEqual(
      [
        [android, 15],
        [iphone, 15],
      ].toSorted(),
    );
  });

  it('skips a user without an active phone', async () => {
    await addPhone('old', { active: false });
    const { sender, provider } = setup(() => []);

    await expect(sender.send(await seedJob())).resolves.toEqual({ skipReason: 'no_push_token' });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('skips when the user turned trading pushes off', async () => {
    await addPhone('iphone');
    await pg.sql`
      INSERT INTO notification_preferences (user_id, category, channel, enabled)
      VALUES (${SELLER}, 'trading', 'push', false)
    `;
    const { sender, provider } = setup(() => []);

    await expect(sender.send(await seedJob())).resolves.toEqual({ skipReason: 'preference_off' });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('skips a push that is older than its TTL', async () => {
    await addPhone('iphone');
    const { sender, provider } = setup(() => []);

    const job = await seedJob(new Date(Date.now() - 61 * MINUTE));

    await expect(sender.send(job)).resolves.toEqual({ skipReason: 'push_expired' });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('gives Expo only the time that is left', async () => {
    await addPhone('iphone');
    const { sender, sent } = setup((messages) => messages.map(() => ok('ticket-1')));

    await sender.send(await seedJob(new Date(Date.now() - 40 * MINUTE)));

    expect(sent[0]![0]!.ttl).toBeGreaterThan(19 * 60);
    expect(sent[0]![0]!.ttl).toBeLessThanOrEqual(20 * 60);
  });

  it('counts as sent when one phone took it, and turns off the phone that is gone', async () => {
    await addPhone('android');
    await addPhone('iphone');
    const job = await seedJob();
    const { sender } = setup((messages) =>
      messages.map((message) =>
        message.to.includes('android') ? failed('DeviceNotRegistered') : ok('ticket-iphone'),
      ),
    );

    await expect(sender.send(job)).resolves.toEqual({ providerMessageId: 'ticket-iphone' });

    expect(await phones()).toEqual([
      { expoToken: 'ExponentPushToken[android]', isActive: false },
      { expoToken: 'ExponentPushToken[iphone]', isActive: true },
    ]);
    expect((await pendingReceipts()).map((r) => r.ticketId)).toEqual(['ticket-iphone']);
  });

  it('fails for good when no phone accepts pushes anymore', async () => {
    await addPhone('iphone');
    const { sender } = setup((messages) => messages.map(() => failed('DeviceNotRegistered')));

    await expect(sender.send(await seedJob())).rejects.toMatchObject({
      code: 'push_no_valid_device',
      permanent: true,
    });
    expect(await phones()).toEqual([{ expoToken: 'ExponentPushToken[iphone]', isActive: false }]);
  });

  it('retries when Expo says the phone gets too many pushes', async () => {
    await addPhone('iphone');
    const { sender } = setup((messages) => messages.map(() => failed('MessageRateExceeded')));

    await expect(sender.send(await seedJob())).rejects.toMatchObject({
      code: 'push_rate_limited',
      permanent: false,
    });
  });

  it('fails and logs an error when the Apple or Google setup is wrong', async () => {
    await addPhone('iphone');
    const { sender, errorLog } = setup((messages) =>
      messages.map(() => failed('InvalidCredentials')),
    );

    await expect(sender.send(await seedJob())).rejects.toMatchObject({
      code: 'push_invalid_credentials',
      permanent: true,
    });
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'InvalidCredentials' }),
      expect.stringContaining('Push credentials are wrong'),
    );
  });

  it('fails for good on other ticket errors', async () => {
    await addPhone('iphone');
    const { sender } = setup((messages) => messages.map(() => failed('MessageTooBig')));

    await expect(sender.send(await seedJob())).rejects.toMatchObject({
      code: 'push_rejected',
      permanent: true,
    });
  });

  it('passes Expo errors on to the worker', async () => {
    await addPhone('iphone');
    const { sender } = setup(() => {
      throw new DeliveryError('Expo is down', { permanent: false, code: 'push_unavailable' });
    });

    await expect(sender.send(await seedJob())).rejects.toMatchObject({ code: 'push_unavailable' });
    expect(await pendingReceipts()).toEqual([]);
  });

  describe('per-user limit', () => {
    it('sends while the user is under the limit', async () => {
      await addPhone('iphone');
      const rate = limiter(true);
      const { sender, provider } = setup((messages) => messages.map((_, i) => ok(`t${i}`)), rate);

      await expect(sender.send(await seedJob())).resolves.toEqual({ providerMessageId: 't0' });
      expect(rate.check).toHaveBeenCalledWith(SELLER, 'push', 'trading');
      expect(provider.send).toHaveBeenCalled();
    });

    it('skips the push when the user is over the limit', async () => {
      await addPhone('iphone');
      const { sender, provider } = setup(() => [], limiter(false));

      await expect(sender.send(await seedJob())).resolves.toEqual({ skipReason: 'rate_limited' });
      expect(provider.send).not.toHaveBeenCalled();
      expect(await pendingReceipts()).toEqual([]);
    });

    it('does not count a push that is skipped for another reason', async () => {
      const rate = limiter(true);
      const { sender } = setup(() => [], rate);

      await expect(sender.send(await seedJob())).resolves.toEqual({ skipReason: 'no_push_token' });
      expect(rate.check).not.toHaveBeenCalled();
    });

    it('does not count a retry again', async () => {
      await addPhone('iphone');
      const rate = limiter(false);
      const { sender, provider } = setup((messages) => messages.map((_, i) => ok(`t${i}`)), rate);

      const retry = { ...(await seedJob()), attempts: 2 }; // the first try was counted, then Expo failed
      await expect(sender.send(retry)).resolves.toEqual({ providerMessageId: 't0' });
      expect(rate.check).not.toHaveBeenCalled();
      expect(provider.send).toHaveBeenCalled();
    });
  });

  describe('quiet hours', () => {
    it('holds the push until quiet hours end', async () => {
      await addPhone('iphone');
      await quietFor(30);
      const rate = limiter(true);
      const { sender, provider } = setup(() => [], rate);

      const result = await sender.send(await seedJob());

      const waitMinutes = (result.delayUntil!.getTime() - Date.now()) / MINUTE;
      expect(waitMinutes).toBeGreaterThan(28);
      expect(waitMinutes).toBeLessThanOrEqual(30);
      expect(provider.send).not.toHaveBeenCalled();
      expect(rate.check).not.toHaveBeenCalled(); // counted when it is really sent
    });

    it('skips the push when it would be too old by the time quiet hours end', async () => {
      await addPhone('iphone');
      await quietFor(120); // the trade push lives 60 minutes
      const { sender, provider } = setup(() => []);

      await expect(sender.send(await seedJob())).resolves.toEqual({ skipReason: 'quiet_hours' });
      expect(provider.send).not.toHaveBeenCalled();
    });

    it('never holds a security push', async () => {
      await addPhone('iphone');
      await quietFor(30);
      const { sender, provider } = setup((messages) => messages.map((_, i) => ok(`t${i}`)));

      await expect(sender.send(await seedJob(new Date(), 'security'))).resolves.toEqual({
        providerMessageId: 't0',
      });
      expect(provider.send).toHaveBeenCalled();
    });

    it('sends outside quiet hours', async () => {
      await addPhone('iphone');
      await pg.sql`
        INSERT INTO notification_settings (user_id, time_zone, quiet_hours_from, quiet_hours_to)
        VALUES (${SELLER}, 'UTC', ${hhmm(60)}, ${hhmm(120)})
      `;
      const { sender } = setup((messages) => messages.map((_, i) => ok(`t${i}`)));

      await expect(sender.send(await seedJob())).resolves.toEqual({ providerMessageId: 't0' });
    });
  });

  it('fails for good when the notification was deleted', async () => {
    await addPhone('iphone');
    const job = await seedJob();
    await pg.sql`DELETE FROM notifications WHERE id = ${job.notificationId}`;
    const { sender } = setup(() => []);

    await expect(sender.send(job)).rejects.toMatchObject({ code: 'notification_gone' });
  });
});
