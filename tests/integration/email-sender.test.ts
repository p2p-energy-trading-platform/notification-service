import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createEmailSender } from '../../src/delivery/channels/email.js';
import { DeliveryError } from '../../src/delivery/errors.js';
import type { UserRateLimiter } from '../../src/delivery/rate-limit.js';
import type { ChannelSender, DeliveryJob } from '../../src/delivery/types.js';
import { createDeliveryWorker } from '../../src/delivery/worker.js';
import type { AuthUser } from '../../src/infrastructure/auth-client/client.js';
import type { EmailMessage, EmailProvider } from '../../src/infrastructure/email/provider.js';
import type { Component } from '../../src/roles.js';
import { testConfig, testUnsubscribeTokens } from '../fixtures/config.js';
import { SELLER } from '../fixtures/events.js';
import { samples } from '../fixtures/notification-samples.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

const DELIVERY_ID = '0b9a7c52-4d1e-4f3a-9b6c-2e8d5f1a7c30';
const MINUTE = 60_000;

const ACTIVE: AuthUser = { email: 'seller@example.com', name: 'Sam Seller', status: 'ACTIVE' };

let pg: TestPostgres;
const running: Component[] = [];

beforeAll(async () => {
  pg = await startPostgres();
});

afterAll(async () => {
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((component) => component.stop()));
  await pg.sql`
    TRUNCATE notifications, email_suppressions, notification_settings, notification_preferences, email_summaries CASCADE
  `;
});

async function setEmail(category: string, enabled: boolean): Promise<void> {
  await pg.sql`
    INSERT INTO notification_preferences (user_id, category, channel, enabled)
    VALUES (${SELLER}, ${category}, 'email', ${enabled})
    ON CONFLICT (user_id, category, channel) DO UPDATE SET enabled = ${enabled}
  `;
}

async function seedNotification(category = 'trading'): Promise<string> {
  await setEmail(category, true);

  const [row] = await pg.sql<{ id: string }[]>`
    INSERT INTO notifications (user_id, type, category, title, body, data, source_event_id, dedupe_key, occurred_at)
    VALUES (${SELLER}, 'trade.sold', ${category}, 'Energy sold', 'body',
            ${pg.sql.json(samples['trade.sold'] as postgres.JSONValue)}, 'evt', gen_random_uuid()::text, now())
    RETURNING id
  `;

  return row!.id;
}

function job(notificationId: string): DeliveryJob {
  return {
    id: DELIVERY_ID,
    notificationId,
    userId: SELLER,
    channel: 'email',
    priority: 50,
    attempts: 1,
  };
}

// A notification with its real email delivery row, as the worker would claim it.
async function seedEmailJob(category = 'trading', type = 'trade.sold'): Promise<DeliveryJob> {
  await setEmail(category, true);

  const [row] = await pg.sql<{ notificationId: string; deliveryId: string }[]>`
    WITH n AS (
      INSERT INTO notifications (user_id, type, category, title, body, data, source_event_id, dedupe_key, occurred_at)
      VALUES (${SELLER}, ${type}, ${category}, 'title', 'body',
              ${pg.sql.json(samples[type] as postgres.JSONValue)}, 'evt', gen_random_uuid()::text, now())
      RETURNING id
    )
    INSERT INTO notification_deliveries (notification_id, user_id, channel, status, priority, attempts)
    SELECT id, ${SELLER}, 'email', 'processing', 50, 1 FROM n
    RETURNING notification_id AS "notificationId", id AS "deliveryId"
  `;

  return { ...job(row!.notificationId), id: row!.deliveryId };
}

const blocked = (resetAt: Date) => ({
  check: vi.fn<UserRateLimiter['check']>(async () => ({
    allowed: false,
    window: '10min',
    resetAt,
  })),
});

const allowed = () => ({
  check: vi.fn<UserRateLimiter['check']>(async () => ({ allowed: true })),
});

async function summaryRow() {
  const rows = await pg.sql<{ deliveryId: string; notificationIds: string[]; sendAt: Date }[]>`
    SELECT delivery_id AS "deliveryId", notification_ids AS "notificationIds", send_at AS "sendAt"
    FROM email_summaries WHERE user_id = ${SELLER}
  `;
  return rows[0];
}

function setup(
  user: AuthUser | (() => Promise<AuthUser>) = ACTIVE,
  rateLimiter?: Pick<UserRateLimiter, 'check'>,
) {
  const sent: EmailMessage[] = [];
  const provider: EmailProvider = {
    send: vi.fn<EmailProvider['send']>(async (message) => {
      sent.push(message);
      return { messageId: 'mailtrap-1' };
    }),
  };
  const getUser = vi.fn<(userId: string) => Promise<AuthUser>>(
    typeof user === 'function' ? user : async () => user,
  );

  const sender = createEmailSender({
    db: () => pg.sql,
    auth: { getUser },
    provider,
    webAppUrl: 'https://app.gridx.example',
    companyAddress: '1 Test Street, Test City',
    unsubscribeTokens: testUnsubscribeTokens(),
    publicApiUrl: 'https://api.gridx.example',
    ...(rateLimiter && { rateLimiter }),
  });

  return { sender, sent, getUser, provider };
}

describe('email sender (real PostgreSQL)', () => {
  it('sends the email with HTML, text and the delivery ID header', async () => {
    const id = await seedNotification();
    const { sender, sent, getUser } = setup();

    await expect(sender.send(job(id))).resolves.toEqual({ providerMessageId: 'mailtrap-1' });

    expect(getUser).toHaveBeenCalledWith(SELLER);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: { email: 'seller@example.com', name: 'Sam Seller' },
      subject: 'You sold 5 kWh on GridX',
      headers: { 'X-GridX-Delivery-Id': DELIVERY_ID },
    });
    expect(sent[0]!.html).toContain('https://app.gridx.example/history/trades');
    expect(sent[0]!.text).toContain('You sold 5 kWh');
  });

  it('adds one-click unsubscribe headers and a footer link with a token for this user and category', async () => {
    const id = await seedNotification();
    const { sender, sent } = setup();

    await sender.send(job(id));

    const headers = sent[0]!.headers!;
    const link = /^<(.+)>$/.exec(headers['List-Unsubscribe']!)?.[1];
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(link).toMatch(
      /^https:\/\/api\.gridx\.example\/api\/v1\/notifications\/unsubscribe\?token=/,
    );

    const token = new URL(link!).searchParams.get('token')!;
    expect(testUnsubscribeTokens().verify(token)).toEqual({ userId: SELLER, category: 'trading' });

    expect(sent[0]!.html).toContain(link!.replaceAll('&', '&amp;'));
    expect(sent[0]!.html).toContain('Unsubscribe from trading emails');
    expect(sent[0]!.text).toContain('Unsubscribe from trading emails');
  });

  it('gives security emails no unsubscribe headers and no footer link', async () => {
    const id = await seedNotification('security');
    const { sender, sent } = setup();

    await sender.send(job(id));

    expect(Object.keys(sent[0]!.headers!)).toEqual(['X-GridX-Delivery-Id']);
    expect(sent[0]!.html).not.toContain('/notifications/unsubscribe');
    expect(sent[0]!.text).not.toContain('Unsubscribe');
  });

  it('leaves out the name when the user has none', async () => {
    const id = await seedNotification();
    const { sender, sent } = setup({ ...ACTIVE, name: '' });

    await sender.send(job(id));

    expect(sent[0]!.to).toEqual({ email: 'seller@example.com' });
  });

  it("formats in the user's locale", async () => {
    const id = await seedNotification();
    await pg.sql`INSERT INTO notification_settings (user_id, locale) VALUES (${SELLER}, 'de-DE')`;
    const { sender, sent } = setup();

    await sender.send(job(id));

    expect(sent[0]!.text).toContain('0,25 AED/kWh');
  });

  it.each([
    ['DISABLED', 'trading', 'user_inactive'],
    ['SUSPENDED', 'trading', 'user_inactive'],
    ['PENDING', 'trading', 'email_unverified'],
  ])('skips a %s user for a %s email', async (status, category, skipReason) => {
    const id = await seedNotification(category);
    const { sender, provider } = setup({ ...ACTIVE, status });

    await expect(sender.send(job(id))).resolves.toEqual({ skipReason });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('skips without asking Auth Service when the user turned these emails off after the job was made', async () => {
    const id = await seedNotification();
    await setEmail('trading', false);
    const { sender, getUser, provider } = setup();

    await expect(sender.send(job(id))).resolves.toEqual({ skipReason: 'preference_off' });
    expect(getUser).not.toHaveBeenCalled();
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('still sends security emails when a preference row says off', async () => {
    const id = await seedNotification('security');
    await setEmail('security', false);
    const { sender, provider } = setup();

    await expect(sender.send(job(id))).resolves.toEqual({ providerMessageId: 'mailtrap-1' });
    expect(provider.send).toHaveBeenCalledOnce();
  });

  it('skips an address on the suppression list', async () => {
    const id = await seedNotification();
    await pg.sql`
      INSERT INTO email_suppressions (email_hash, reason)
      VALUES (encode(sha256('seller@example.com'), 'hex'), 'complaint')
    `;
    const { sender, provider } = setup({ ...ACTIVE, email: 'Seller@Example.com' });

    await expect(sender.send(job(id))).resolves.toEqual({ skipReason: 'email_suppressed' });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('fails for good when the notification was deleted, without asking Auth Service', async () => {
    const { sender, getUser } = setup();

    await expect(sender.send(job('00000000-0000-4000-8000-000000000000'))).rejects.toMatchObject({
      code: 'notification_gone',
      permanent: true,
    });
    expect(getUser).not.toHaveBeenCalled();
  });

  it('fails for good when the stored data cannot be rendered', async () => {
    const id = await seedNotification();
    await pg.sql`UPDATE notifications SET data = '{}' WHERE id = ${id}`;
    const { sender } = setup();

    await expect(sender.send(job(id))).rejects.toMatchObject({
      code: 'render_failed',
      permanent: true,
    });
  });

  it('passes a temporary Auth Service error on, so the worker retries', async () => {
    const id = await seedNotification();
    const { sender, provider } = setup(async () => {
      throw new DeliveryError('Auth Service error (Unavailable)', {
        permanent: false,
        code: 'auth_unavailable',
      });
    });

    await expect(sender.send(job(id))).rejects.toMatchObject({ code: 'auth_unavailable' });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('still delivers in-app while Mailtrap is down, and retries the email', async () => {
    const id = await seedNotification();
    const [inAppJob, emailJob] = await pg.sql<{ id: string }[]>`
      INSERT INTO notification_deliveries (notification_id, user_id, channel, priority)
      VALUES (${id}, ${SELLER}, 'in_app', 50), (${id}, ${SELLER}, 'email', 50)
      RETURNING id
    `;

    const email = createEmailSender({
      db: () => pg.sql,
      auth: { getUser: async () => ACTIVE },
      provider: {
        send: async () => {
          throw new DeliveryError('Mailtrap error (503)', {
            permanent: false,
            code: 'email_unavailable',
          });
        },
      },
      webAppUrl: 'https://app.gridx.example',
      companyAddress: '1 Test Street, Test City',
      unsubscribeTokens: testUnsubscribeTokens(),
      publicApiUrl: 'https://api.gridx.example',
    });
    const inApp: ChannelSender = { channel: 'in_app', send: async () => ({}) };

    const worker = createDeliveryWorker({
      log,
      db: () => pg.sql,
      senders: [inApp, email],
      pollIntervalMs: 50,
    });
    running.push(worker);
    await worker.start();

    const status = async (jobId: string) =>
      (
        await pg.sql<{ status: string }[]>`
        SELECT status FROM notification_deliveries WHERE id = ${jobId}
      `
      )[0]!.status;

    await vi.waitFor(
      async () => {
        expect(await status(inAppJob!.id)).toBe('sent');
        expect(await status(emailJob!.id)).toBe('retrying');
      },
      { timeout: 10_000, interval: 50 },
    );
  });
});

describe('email limit and summary (real PostgreSQL)', () => {
  it('sends while the user is under the limit', async () => {
    const rate = allowed();
    const { sender, sent } = setup(ACTIVE, rate);

    await expect(sender.send(await seedEmailJob())).resolves.toEqual({
      providerMessageId: 'mailtrap-1',
    });
    expect(rate.check).toHaveBeenCalledWith(SELLER, 'email', 'trading');
    expect(sent).toHaveLength(1);
  });

  it('holds the first email over the limit until the limit resets', async () => {
    const resetAt = new Date(Date.now() + 10 * MINUTE);
    const { sender, sent } = setup(ACTIVE, blocked(resetAt));
    const first = await seedEmailJob();

    await expect(sender.send(first)).resolves.toEqual({ delayUntil: resetAt });

    expect(sent).toEqual([]);
    expect(await summaryRow()).toEqual({
      deliveryId: first.id,
      notificationIds: [first.notificationId],
      sendAt: resetAt,
    });
  });

  it('adds later emails over the limit to the same summary', async () => {
    const resetAt = new Date(Date.now() + 10 * MINUTE);
    const { sender, sent } = setup(ACTIVE, blocked(resetAt));
    const first = await seedEmailJob();
    const second = await seedEmailJob();

    await sender.send(first);
    await expect(sender.send(second)).resolves.toEqual({ skipReason: 'in_summary' });

    expect(sent).toEqual([]);
    expect(await summaryRow()).toMatchObject({
      deliveryId: first.id,
      notificationIds: [first.notificationId, second.notificationId],
    });
  });

  it('sends one summary email with every waiting item when the limit resets', async () => {
    const { sender, sent } = setup(ACTIVE, blocked(new Date(Date.now() - 1_000)));
    const first = await seedEmailJob();
    const second = await seedEmailJob('trading', 'trade.bought');
    await sender.send(first);
    await sender.send(second);

    await expect(sender.send(first)).resolves.toEqual({ providerMessageId: 'mailtrap-1' }); // claimed again at the reset time

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      subject: 'You have 2 new notifications on GridX',
      headers: { 'X-GridX-Delivery-Id': first.id },
    });
    expect(sent[0]!.text).toContain('Energy sold');
    expect(sent[0]!.text).toContain('Energy bought');
    expect(sent[0]!.text).toContain('Unsubscribe from trading emails'); // one category
    expect(sent[0]!.headers!['List-Unsubscribe']).toBeDefined();
    expect(await summaryRow()).toBeUndefined();
  });

  it('sends the normal email when only one item waited', async () => {
    const { sender, sent } = setup(ACTIVE, blocked(new Date(Date.now() - 1_000)));
    const only = await seedEmailJob();
    await sender.send(only);

    await sender.send(only);

    expect(sent[0]!.subject).toBe('You sold 5 kWh on GridX');
  });

  it('waits longer when a later item hit the day limit', async () => {
    const soon = new Date(Date.now() + 10 * MINUTE);
    const tomorrow = new Date(Date.now() + 600 * MINUTE);
    const first = await seedEmailJob();
    const second = await seedEmailJob();

    await setup(ACTIVE, blocked(soon)).sender.send(first);
    await setup(ACTIVE, blocked(tomorrow)).sender.send(second);

    const { sender, sent } = setup(ACTIVE, allowed());
    await expect(sender.send(first)).resolves.toEqual({ delayUntil: tomorrow });
    expect(sent).toEqual([]);
  });

  it('leaves out items the user turned off while they waited', async () => {
    const { sender, sent } = setup(ACTIVE, blocked(new Date(Date.now() - 1_000)));
    const first = await seedEmailJob();
    await sender.send(first);
    await setEmail('trading', false);

    await expect(sender.send(first)).resolves.toEqual({ skipReason: 'preference_off' });
    expect(sent).toEqual([]);
    expect(await summaryRow()).toBeUndefined();
  });

  it('lets a new email take over a summary whose job died', async () => {
    const dead = await seedEmailJob();
    await pg.sql`
      INSERT INTO email_summaries (user_id, delivery_id, notification_ids, send_at)
      VALUES (${SELLER}, ${dead.id}, ARRAY[${dead.notificationId}]::uuid[], now() - interval '2 hours')
    `;
    const resetAt = new Date(Date.now() + 10 * MINUTE);
    const next = await seedEmailJob();

    await expect(setup(ACTIVE, blocked(resetAt)).sender.send(next)).resolves.toEqual({
      delayUntil: resetAt,
    });
    expect(await summaryRow()).toMatchObject({
      deliveryId: next.id,
      notificationIds: [next.notificationId],
    });
  });

  it('does not count a retry again', async () => {
    const rate = blocked(new Date(Date.now() + 10 * MINUTE));
    const { sender, sent } = setup(ACTIVE, rate);

    const retry = { ...(await seedEmailJob()), attempts: 2 }; // the first try was counted, then Mailtrap failed
    await sender.send(retry);

    expect(rate.check).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });

  it('does not count an email that is skipped for another reason', async () => {
    const rate = allowed();
    const { sender } = setup({ ...ACTIVE, status: 'PENDING' }, rate);

    await expect(sender.send(await seedEmailJob())).resolves.toEqual({
      skipReason: 'email_unverified',
    });
    expect(rate.check).not.toHaveBeenCalled();
  });
});
