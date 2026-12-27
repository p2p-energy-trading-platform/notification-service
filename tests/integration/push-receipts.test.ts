import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { DeliveryError } from '../../src/delivery/errors.js';
import type { PushProvider, PushReceipt } from '../../src/infrastructure/push/provider.js';
import {
  checkAllDueReceipts,
  checkPushReceipts,
  createPushReceiptJob,
} from '../../src/jobs/push-receipts.js';
import { testConfig } from '../fixtures/config.js';
import { SELLER } from '../fixtures/events.js';
import { samples } from '../fixtures/notification-samples.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

let pg: TestPostgres;

beforeAll(async () => {
  pg = await startPostgres();
});

afterAll(async () => {
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await pg.sql`TRUNCATE notifications, push_tokens CASCADE`;
});

interface SeededTicket {
  deliveryId: string;
  pushTokenId: string;
}

// A sent push delivery with one ticket waiting for its receipt.
async function seedTicket(
  ticketId: string,
  options: { checkAfter?: string; createdAt?: string } = {},
): Promise<SeededTicket> {
  const [notification] = await pg.sql<{ id: string }[]>`
    INSERT INTO notifications (user_id, type, category, title, body, data, source_event_id, dedupe_key, occurred_at)
    VALUES (${SELLER}, 'trade.sold', 'trading', 'Energy sold', 'body',
            ${pg.sql.json(samples['trade.sold'] as postgres.JSONValue)}, 'evt', gen_random_uuid()::text, now())
    RETURNING id
  `;
  const [delivery] = await pg.sql<{ id: string }[]>`
    INSERT INTO notification_deliveries (notification_id, user_id, channel, status, priority)
    VALUES (${notification!.id}, ${SELLER}, 'push', 'sent', 50)
    RETURNING id
  `;
  const [token] = await pg.sql<{ id: string }[]>`
    INSERT INTO push_tokens (user_id, installation_id, expo_token, platform)
    VALUES (${SELLER}, ${`install-${ticketId}`}, ${`ExponentPushToken[${ticketId}]`}, 'ios')
    RETURNING id
  `;
  await pg.sql`
    INSERT INTO push_receipts_pending (ticket_id, delivery_id, push_token_id, check_after, created_at)
    VALUES (${ticketId}, ${delivery!.id}, ${token!.id},
            now() + ${options.checkAfter ?? '-1 minute'}::interval,
            now() + ${options.createdAt ?? '-16 minutes'}::interval)
  `;

  return { deliveryId: delivery!.id, pushTokenId: token!.id };
}

function fakeExpo(receipts: Record<string, PushReceipt>) {
  const getReceipts = vi.fn<PushProvider['getReceipts']>(
    async (ids) =>
      new Map(ids.flatMap((id) => (receipts[id] ? [[id, receipts[id]] as const] : []))),
  );
  const provider: PushProvider = { send: vi.fn<PushProvider['send']>(), getReceipts };

  return { provider, getReceipts };
}

const check = (provider: PushProvider) => checkPushReceipts({ db: () => pg.sql, provider, log });

const okFor = (ids: string[]) =>
  Object.fromEntries(ids.map((id) => [id, { status: 'ok' } as const]));

async function seedTickets(ids: string[]) {
  for (const id of ids) await seedTicket(id);
}

async function waitingTickets(): Promise<string[]> {
  const rows = await pg.sql<{ ticketId: string }[]>`
    SELECT ticket_id AS "ticketId" FROM push_receipts_pending ORDER BY ticket_id
  `;
  return rows.map((row) => row.ticketId);
}

async function phoneActive(id: string): Promise<boolean> {
  const [row] = await pg.sql<{ isActive: boolean }[]>`
    SELECT is_active AS "isActive" FROM push_tokens WHERE id = ${id}
  `;
  return row!.isActive;
}

async function deliveryStatus(id: string) {
  const [row] = await pg.sql<{ status: string; code: string | null }[]>`
    SELECT status, last_error_code AS code FROM notification_deliveries WHERE id = ${id}
  `;
  return row;
}

const failure = (error: string): PushReceipt => ({
  status: 'error',
  message: `${error} message`,
  error,
});

describe('push receipt check (real PostgreSQL)', () => {
  it('leaves tickets that are not due yet', async () => {
    await seedTicket('ticket-new', { checkAfter: '10 minutes', createdAt: '-5 minutes' });
    const { provider, getReceipts } = fakeExpo({});

    await check(provider);

    expect(getReceipts).not.toHaveBeenCalled();
    expect(await waitingTickets()).toEqual(['ticket-new']);
  });

  it('removes a delivered ticket and changes nothing else', async () => {
    const { deliveryId, pushTokenId } = await seedTicket('ticket-ok');
    const { provider } = fakeExpo({ 'ticket-ok': { status: 'ok' } });

    expect(await check(provider)).toMatchObject({ checked: 1, phonesTurnedOff: 0 });

    expect(await waitingTickets()).toEqual([]);
    expect(await phoneActive(pushTokenId)).toBe(true);
    expect(await deliveryStatus(deliveryId)).toMatchObject({ status: 'sent' });
  });

  it('turns off a phone whose app was deleted', async () => {
    const { deliveryId, pushTokenId } = await seedTicket('ticket-gone');
    const { provider } = fakeExpo({ 'ticket-gone': failure('DeviceNotRegistered') });

    expect(await check(provider)).toMatchObject({ phonesTurnedOff: 1 });

    expect(await phoneActive(pushTokenId)).toBe(false);
    expect(await deliveryStatus(deliveryId)).toMatchObject({ status: 'sent' }); // the push was sent; the phone is just gone
    expect(await waitingTickets()).toEqual([]);
  });

  it.each(['InvalidCredentials', 'MismatchSenderId'])(
    'fails the delivery and logs an error for %s',
    async (error) => {
      const { deliveryId, pushTokenId } = await seedTicket('ticket-keys');
      const { provider } = fakeExpo({ 'ticket-keys': failure(error) });
      const errorLog = vi.spyOn(log, 'error');

      expect(await check(provider)).toMatchObject({ deliveriesFailed: 1 });

      expect(await deliveryStatus(deliveryId)).toEqual({
        status: 'failed',
        code: 'push_invalid_credentials',
      });
      expect(await phoneActive(pushTokenId)).toBe(true);
      expect(errorLog).toHaveBeenCalledWith(
        expect.objectContaining({ deliveryId, error }),
        expect.stringContaining('Push credentials are wrong'),
      );
    },
  );

  it('logs other receipt errors and removes the ticket', async () => {
    const { deliveryId } = await seedTicket('ticket-big');
    const { provider } = fakeExpo({ 'ticket-big': failure('MessageTooBig') });
    const warnLog = vi.spyOn(log, 'warn');

    await check(provider);

    expect(await deliveryStatus(deliveryId)).toMatchObject({ status: 'sent' });
    expect(warnLog).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'MessageTooBig' }),
      'Push was not delivered',
    );
    expect(await waitingTickets()).toEqual([]);
  });

  it('asks again next run when the receipt is not ready', async () => {
    await seedTicket('ticket-slow');
    const { provider } = fakeExpo({});

    expect(await check(provider)).toMatchObject({ checked: 0, waiting: 1 });
    expect(await waitingTickets()).toEqual(['ticket-slow']);

    const [row] = await pg.sql<{ later: boolean }[]>`
      SELECT check_after > now() + interval '4 minutes' AS later FROM push_receipts_pending
    `;
    expect(row!.later).toBe(true); // moved to the next run
  });

  it('gives up on a ticket that is a day old without a receipt', async () => {
    await seedTicket('ticket-ancient', { createdAt: '-25 hours' });
    const { provider } = fakeExpo({});

    await check(provider);

    expect(await waitingTickets()).toEqual([]);
  });

  it('keeps every ticket when Expo cannot be reached', async () => {
    await seedTicket('ticket-a');
    const provider: PushProvider = {
      send: vi.fn<PushProvider['send']>(),
      getReceipts: vi.fn<PushProvider['getReceipts']>(async () => {
        throw new DeliveryError('Expo is down', { permanent: false, code: 'push_unavailable' });
      }),
    };

    await expect(check(provider)).rejects.toMatchObject({ code: 'push_unavailable' });
    expect(await waitingTickets()).toEqual(['ticket-a']);
  });

  it('lets only one copy check at a time', async () => {
    await seedTicket('ticket-shared');
    let release!: () => void;
    const slow: PushProvider = {
      send: vi.fn<PushProvider['send']>(),
      getReceipts: vi.fn<PushProvider['getReceipts']>(async (ids) => {
        await new Promise<void>((resolve) => (release = resolve));
        return new Map(ids.map((id) => [id, { status: 'ok' } as const]));
      }),
    };
    const { provider: second, getReceipts: secondAsks } = fakeExpo({});

    const first = check(slow);
    await vi.waitFor(() => expect(slow.getReceipts).toHaveBeenCalled());

    await expect(check(second)).resolves.toBeUndefined(); // the lock is taken
    expect(secondAsks).not.toHaveBeenCalled();

    release();
    await expect(first).resolves.toMatchObject({ checked: 1 });
  });

  it('checks batch after batch until nothing is due', async () => {
    const ids = ['t1', 't2', 't3', 't4', 't5'];
    await seedTickets(ids);
    const { provider, getReceipts } = fakeExpo(okFor(ids));

    const result = await checkAllDueReceipts({ db: () => pg.sql, provider, log, batchSize: 2 });

    expect(result).toMatchObject({ checked: 5, more: false });
    expect(getReceipts).toHaveBeenCalledTimes(3); // 2 + 2 + 1
    expect(await waitingTickets()).toEqual([]);
  });

  it('does not ask twice in one run for a receipt that is not ready', async () => {
    await seedTickets(['t1', 't2', 't3']);
    const { provider, getReceipts } = fakeExpo({});

    const result = await checkAllDueReceipts({ db: () => pg.sql, provider, log, batchSize: 2 });

    expect(result).toMatchObject({ checked: 0, waiting: 3 });
    expect(getReceipts).toHaveBeenCalledTimes(2); // 2 + 1, then nothing is due
    expect(await waitingTickets()).toEqual(['t1', 't2', 't3']);
  });

  it('stops when the time is up and leaves the rest for the next run', async () => {
    const ids = ['t1', 't2', 't3', 't4', 't5'];
    await seedTickets(ids);
    const { provider, getReceipts } = fakeExpo(okFor(ids));

    await checkAllDueReceipts({ db: () => pg.sql, provider, log, batchSize: 2, maxRunMs: 0 });

    expect(getReceipts).toHaveBeenCalledTimes(1);
    expect(await waitingTickets()).toHaveLength(3);
  });

  it('runs on a timer and stops cleanly', async () => {
    await seedTicket('ticket-timer');
    const { provider, getReceipts } = fakeExpo({ 'ticket-timer': { status: 'ok' } });
    const job = createPushReceiptJob({ db: () => pg.sql, provider, log, intervalMs: 20 });

    job.start();
    await vi.waitFor(async () => expect(await waitingTickets()).toEqual([]));
    await job.stop();

    expect(getReceipts).toHaveBeenCalled();
  });
});
