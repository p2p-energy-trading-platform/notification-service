import { setTimeout as delay } from 'node:timers/promises';

import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { DeliveryError } from '../../src/delivery/errors.js';
import { createDeliveryQueue } from '../../src/delivery/queue.js';
import type { ChannelSender, DeliveryJob } from '../../src/delivery/types.js';
import { createDeliveryWorker } from '../../src/delivery/worker.js';
import type { Channel } from '../../src/features/preferences/defaults.js';
import { isEmailSuppressed } from '../../src/features/suppressions/suppressions.js';
import { reapStuckJobs } from '../../src/jobs/stuck-jobs-reaper.js';
import type { Component } from '../../src/roles.js';
import { testConfig } from '../fixtures/config.js';
import { BUYER } from '../fixtures/events.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

let pg: TestPostgres;
const running: Component[] = [];
const clients: postgres.Sql[] = [];

beforeAll(async () => {
  pg = await startPostgres();
});

afterAll(async () => {
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((component) => component.stop()));
  await Promise.all(clients.splice(0).map((sql) => sql.end()));
  await pg.sql`TRUNCATE notifications CASCADE`;
});

function client(): postgres.Sql {
  const sql = postgres(pg.url, {
    onnotice: () => {},
    connection: { search_path: 'notification_data' },
  });
  clients.push(sql);
  return sql;
}

interface JobSeed {
  channel?: Channel;
  priority?: number;
  status?: string;
  attempts?: number;
  lockedUntil?: string;
}

async function seedJob(seed: JobSeed = {}): Promise<string> {
  const [notification] = await pg.sql<{ id: string }[]>`
    INSERT INTO notifications (user_id, type, category, title, body, source_event_id, dedupe_key, occurred_at)
    VALUES (${BUYER}, 'trade.bought', 'trading', 'Energy bought', 'body', 'evt',
            gen_random_uuid()::text, now())
    RETURNING id
  `;

  const [job] = await pg.sql<{ id: string }[]>`
    INSERT INTO notification_deliveries
      (notification_id, user_id, channel, status, priority, attempts, locked_until)
    VALUES (
      ${notification!.id}, ${BUYER}, ${seed.channel ?? 'push'}::delivery_channel,
      ${seed.status ?? 'pending'}::delivery_status, ${seed.priority ?? 50}, ${seed.attempts ?? 0},
      ${seed.lockedUntil ? pg.sql`now() + ${seed.lockedUntil}::interval` : null}
    )
    RETURNING id
  `;

  return job!.id;
}

async function jobRow(id: string) {
  const [row] = await pg.sql<
    {
      status: string;
      attempts: number;
      lastErrorCode: string | null;
      providerMessageId: string | null;
      skipReason: string | null;
      lockedUntil: Date | null;
      retryInSeconds: number | null;
    }[]
  >`
    SELECT status, attempts, last_error_code AS "lastErrorCode",
           provider_message_id AS "providerMessageId",
           skip_reason AS "skipReason", locked_until AS "lockedUntil",
           EXTRACT(EPOCH FROM next_attempt_at - now())::float AS "retryInSeconds"
    FROM notification_deliveries
    WHERE id = ${id}
  `;

  return row!;
}

async function startWorker(
  senders: ChannelSender[],
  options: { pollIntervalMs?: number; batchSize?: number } = {},
) {
  const sql = client();
  const worker = createDeliveryWorker({
    log,
    db: () => sql,
    senders,
    pollIntervalMs: options.pollIntervalMs ?? 50,
    batchSize: options.batchSize ?? 10,
  });

  running.push(worker);
  await worker.start();
  return worker;
}

function sender(channel: Channel, send: ChannelSender['send']): ChannelSender {
  return { channel, send };
}

const waitUntil = (check: () => Promise<void> | void) =>
  vi.waitFor(check, { timeout: 20_000, interval: 50 });

describe('delivery worker (real PostgreSQL)', () => {
  it('never sends the same job twice with two workers running at the same time', async () => {
    const ids = await Promise.all(Array.from({ length: 60 }, () => seedJob()));
    const sent: string[] = [];

    const recordingSender = () =>
      sender('push', async (job) => {
        await delay(Math.random() * 20);
        sent.push(job.id);
        return { providerMessageId: `ticket-${job.id}` };
      });

    await Promise.all([
      startWorker([recordingSender()], { batchSize: 5 }),
      startWorker([recordingSender()], { batchSize: 5 }),
    ]);

    await waitUntil(() => expect(sent).toHaveLength(60));
    await delay(300);

    expect(sent).toHaveLength(60);
    expect(new Set(sent)).toEqual(new Set(ids));

    const [counts] = await pg.sql<{ sent: number }[]>`
      SELECT count(*) FILTER (WHERE status = 'sent')::int AS sent FROM notification_deliveries
    `;
    expect(counts!.sent).toBe(60);
  });

  it('claims the highest priority first', async () => {
    const low = await seedJob({ priority: 10 });
    const high = await seedJob({ priority: 50 });
    const middle = await seedJob({ priority: 30 });
    const order: string[] = [];

    await startWorker([sender('push', async (job) => (order.push(job.id), {}))], { batchSize: 1 });

    await waitUntil(() => expect(order).toEqual([high, middle, low]));
  });

  it('keeps each channel independent, so a slow provider does not block others', async () => {
    const pushJob = await seedJob({ channel: 'push' });
    const inAppJob = await seedJob({ channel: 'in_app' });
    const inAppSent: string[] = [];
    const slowProvider = Promise.withResolvers<void>();

    await startWorker([
      sender('push', async () => (await slowProvider.promise, {})),
      sender('in_app', async (job) => (inAppSent.push(job.id), {})),
    ]);

    await waitUntil(() => expect(inAppSent).toEqual([inAppJob]));
    expect((await jobRow(pushJob)).status).toBe('processing');

    slowProvider.resolve();
    await waitUntil(async () => expect((await jobRow(pushJob)).status).toBe('sent'));
  });

  it('wakes up on NOTIFY without waiting for the poll', async () => {
    const sent: string[] = [];
    await startWorker([sender('push', async (job) => (sent.push(job.id), {}))], {
      pollIntervalMs: 60_000,
    });
    await delay(200);

    const id = await seedJob();
    await pg.sql`SELECT pg_notify('notification_deliveries', '')`;

    await vi.waitFor(() => expect(sent).toEqual([id]), { timeout: 3_000, interval: 20 });
  });

  it('polls when no NOTIFY arrives', async () => {
    const sent: string[] = [];
    await startWorker([sender('push', async (job) => (sent.push(job.id), {}))], {
      pollIntervalMs: 1_000,
    });
    await delay(200);

    const id = await seedJob();

    await vi.waitFor(() => expect(sent).toEqual([id]), { timeout: 3_000, interval: 50 });
  });

  it('stores a sent job with its provider message id', async () => {
    const id = await seedJob();
    await startWorker([sender('push', async () => ({ providerMessageId: 'ticket-1' }))]);

    await waitUntil(async () =>
      expect(await jobRow(id)).toMatchObject({
        status: 'sent',
        attempts: 1,
        providerMessageId: 'ticket-1',
      }),
    );
  });

  it('stores a skipped job with its reason and never claims it again', async () => {
    const id = await seedJob({ channel: 'email' });
    const send = vi.fn<ChannelSender['send']>(async () => ({ skipReason: 'email_unverified' }));
    await startWorker([sender('email', send)]);

    await waitUntil(async () =>
      expect(await jobRow(id)).toMatchObject({
        status: 'skipped',
        attempts: 1,
        skipReason: 'email_unverified',
        lockedUntil: null,
      }),
    );

    await delay(300);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('delays a job without using up an attempt', async () => {
    const id = await seedJob({ attempts: 2 });
    const until = new Date(Date.now() + 3_600_000);
    const send = vi.fn<ChannelSender['send']>(async () => ({ delayUntil: until }));
    await startWorker([sender('push', send)]);

    await waitUntil(async () => expect(send).toHaveBeenCalledTimes(1));
    await waitUntil(async () =>
      expect(await jobRow(id)).toMatchObject({ status: 'pending', attempts: 2, lockedUntil: null }),
    );

    const row = await jobRow(id);
    expect(row.retryInSeconds).toBeGreaterThan(3_590);
    expect(row.retryInSeconds).toBeLessThanOrEqual(3_600);

    await delay(300);
    expect(send).toHaveBeenCalledTimes(1); // not claimed again before the time
  });

  it('schedules a retry with backoff after a temporary error', async () => {
    const id = await seedJob();
    await startWorker([
      sender('push', async () => {
        throw new DeliveryError('Expo returned 503', {
          permanent: false,
          code: 'provider_unavailable',
        });
      }),
    ]);

    await waitUntil(async () => expect((await jobRow(id)).status).toBe('retrying'));

    const row = await jobRow(id);
    expect(row).toMatchObject({ attempts: 1, lastErrorCode: 'provider_unavailable' });
    expect(row.retryInSeconds).toBeGreaterThan(25);
    expect(row.retryInSeconds).toBeLessThanOrEqual(36);
  });

  it('fails a permanent error immediately', async () => {
    const id = await seedJob();
    await startWorker([
      sender('push', async () => {
        throw new DeliveryError('Device not registered', {
          permanent: true,
          code: 'invalid_token',
        });
      }),
    ]);

    await waitUntil(async () =>
      expect(await jobRow(id)).toMatchObject({
        status: 'failed',
        attempts: 1,
        lastErrorCode: 'invalid_token',
      }),
    );
  });

  it('fails a temporary error on the 6th attempt', async () => {
    const id = await seedJob({ status: 'retrying', attempts: 5 });
    await startWorker([
      sender('push', async () => {
        throw new Error('timeout');
      }),
    ]);

    await waitUntil(async () =>
      expect(await jobRow(id)).toMatchObject({
        status: 'failed',
        attempts: 6,
        lastErrorCode: 'unknown',
      }),
    );
  });
});

describe('stuck jobs reaper (real PostgreSQL)', () => {
  it('re-queues jobs stuck in processing after locked_until', async () => {
    const stuck = await seedJob({ status: 'processing', attempts: 2, lockedUntil: '-1 second' });
    const busy = await seedJob({ status: 'processing', attempts: 1, lockedUntil: '1 minute' });

    expect(await reapStuckJobs(pg.sql)).toBe(1);

    expect(await jobRow(stuck)).toMatchObject({
      status: 'retrying',
      attempts: 2,
      lastErrorCode: 'stuck',
    });
    expect((await jobRow(busy)).status).toBe('processing');
  });

  it('fails a stuck job that already used all its attempts', async () => {
    const id = await seedJob({ status: 'processing', attempts: 6, lockedUntil: '-1 second' });

    await reapStuckJobs(pg.sql);

    expect(await jobRow(id)).toMatchObject({ status: 'failed', lastErrorCode: 'stuck' });
  });

  it('ignores the result of a worker whose job was re-queued and claimed again', async () => {
    await seedJob();
    const queue = createDeliveryQueue(() => pg.sql);

    const [lost] = await queue.claim('push', 1, 0);
    await delay(10);
    await reapStuckJobs(pg.sql);
    const [current] = await queue.claim('push', 1, 60);

    await queue.markSent(lost as DeliveryJob, 'late');

    expect(await jobRow(current!.id)).toMatchObject({
      status: 'processing',
      attempts: 2,
      providerMessageId: null,
    });
  });
});

describe('email suppressions (real PostgreSQL)', () => {
  afterEach(async () => {
    await pg.sql`TRUNCATE email_suppressions`;
  });

  it('finds a suppressed address whatever its case and spaces', async () => {
    await pg.sql`
      INSERT INTO email_suppressions (email_hash, reason)
      VALUES (encode(sha256('bounced@example.com'), 'hex'), 'hard_bounce')
    `;

    expect(await isEmailSuppressed(pg.sql, ' Bounced@Example.COM ')).toBe(true);
    expect(await isEmailSuppressed(pg.sql, 'other@example.com')).toBe(false);
  });
});
