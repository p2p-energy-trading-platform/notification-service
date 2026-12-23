import { randomUUID } from 'node:crypto';

import { fromBinary } from '@bufbuild/protobuf';
import { timestampNow } from '@bufbuild/protobuf/wkt';
import type { KafkaJS } from '@confluentinc/kafka-javascript';
import { createClient } from '@connectrpc/connect';
import { createGrpcTransport } from '@connectrpc/connect-node';
import {
  NotificationService,
  type RealtimeUserEvent,
  RealtimeUserEventSchema,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { unreadCountKey } from '../../src/features/inbox/unread-count.js';
import { createRedisClient, type RedisClient } from '../../src/infrastructure/redis/client.js';
import { createRealtimePublisher, withPublisher } from '../../src/realtime/publisher.js';
import { type Component, createRoleComponents } from '../../src/roles.js';
import { USER_ID_HEADER } from '../../src/transport/grpc/caller.js';
import { createGrpcServer } from '../../src/transport/grpc/server.js';
import { testConfig, testUnsubscribeTokens } from '../fixtures/config.js';
import { BUYER } from '../fixtures/events.js';
import {
  startKafka,
  startPostgres,
  startRedis,
  type TestKafka,
  type TestPostgres,
  type TestRedis,
} from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;
const TOPIC = 'realtime.user-events.v1';

let pg: TestPostgres;
let redisContainer: TestRedis;
let kafka: TestKafka;
let redis: RedisClient;
let workerDb: postgres.Sql;
let consumer: KafkaJS.Consumer;
const running: Component[] = [];
const received: { key: string; event: RealtimeUserEvent }[] = [];

beforeAll(async () => {
  [pg, redisContainer, kafka] = await Promise.all([startPostgres(), startRedis(), startKafka()]);
  redis = createRedisClient({ url: redisContainer.url });
  await redis.connect();
  workerDb = postgres(pg.url, { connection: { search_path: 'notification_data' } });

  await kafka.admin.createTopics({ topics: [{ topic: TOPIC, numPartitions: 1 }] });
  consumer = kafka.kafka.consumer({
    kafkaJS: { groupId: `gateway-${randomUUID()}`, fromBeginning: true },
  });
  await consumer.connect();
  await consumer.subscribe({ topics: [TOPIC] });
  await consumer.run({
    eachMessage: async ({ message }) => {
      received.push({
        key: String(message.key),
        event: fromBinary(RealtimeUserEventSchema, message.value!),
      });
    },
  });
});

afterAll(async () => {
  await consumer?.disconnect();
  await kafka?.admin.disconnect();
  await redis?.close();
  await workerDb?.end();
  await pg?.sql.end();
  await Promise.all([
    pg?.container.stop(),
    redisContainer?.container.stop(),
    kafka?.container.stop(),
  ]);
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((component) => component.stop()));
  await pg.sql`TRUNCATE notifications CASCADE`;
  await redis.flushAll();
  received.length = 0;
});

async function seed(options: { archived?: boolean } = {}) {
  const [notification] = await pg.sql<{ id: string }[]>`
    INSERT INTO notifications (
      user_id, type, category, title, body, data, source_event_id, dedupe_key, occurred_at,
      archived_at
    ) VALUES (
      ${BUYER}, 'trade.bought', 'trading', 'Energy bought', 'You bought 4 kWh',
      ${pg.sql.json({ tradeId: 't-1' })}, 'evt', gen_random_uuid()::text, now(),
      ${options.archived ? pg.sql`now()` : null}
    )
    RETURNING id
  `;
  return notification!.id;
}

async function seedJob(notificationId: string): Promise<string> {
  const [job] = await pg.sql<{ id: string }[]>`
    INSERT INTO notification_deliveries (notification_id, user_id, channel, status, priority)
    VALUES (${notificationId}, ${BUYER}, 'in_app', 'pending', 50)
    RETURNING id
  `;
  return job!.id;
}

async function jobState(id: string) {
  const [row] = await pg.sql<{ status: string; code: string | null }[]>`
    SELECT status, last_error_code AS code FROM notification_deliveries WHERE id = ${id}
  `;
  return row;
}

function configFor(brokers: string[]) {
  return testConfig({ SERVICE_ROLES: 'worker', KAFKA_BROKERS: brokers.join(',') });
}

async function startWorker(brokers = kafka.brokers) {
  const [worker] = createRoleComponents({
    config: configFor(brokers),
    log,
    db: () => workerDb,
    redis: () => redis,
  });
  running.push(worker!);
  await worker!.start();
}

async function startApi(brokers = kafka.brokers) {
  const publisher = createRealtimePublisher({ config: configFor(brokers), log });
  const server = createGrpcServer({
    host: '127.0.0.1',
    port: 0,
    log,
    db: () => pg.sql,
    redis: () => redis,
    publisher,
    unsubscribeTokens: testUnsubscribeTokens(),
  });
  const component = withPublisher(server, publisher);
  running.push(component);
  await component.start();

  return createClient(
    NotificationService,
    createGrpcTransport({
      baseUrl: `http://127.0.0.1:${server.port()}`,
      interceptors: [
        (next) => (request) => {
          request.header.set(USER_ID_HEADER, BUYER);
          return next(request);
        },
      ],
    }),
  );
}

const waitUntil = (check: () => Promise<void> | void) =>
  vi.waitFor(check, { timeout: 30_000, interval: 50 });

describe('realtime events (real PostgreSQL, Redis and Kafka)', () => {
  it('publishes notification.created keyed by user with the unread count', async () => {
    await seed();
    const notificationId = await seed();
    const jobId = await seedJob(notificationId);
    await redis.set(unreadCountKey(BUYER), '1'); // stale

    await startWorker();

    await waitUntil(() => expect(received).toHaveLength(1));
    expect(received[0]!.key).toBe(BUYER);
    expect(received[0]!.event).toMatchObject({
      eventId: jobId,
      schemaVersion: 1,
      type: 'notification.created',
      userId: BUYER,
      unreadCount: 2,
      notification: { id: notificationId, title: 'Energy bought', data: { tradeId: 't-1' } },
    });
    expect(received[0]!.event.occurredAt).toBeDefined();
    expect(await redis.get(unreadCountKey(BUYER))).toBe('2');
    await waitUntil(async () => expect((await jobState(jobId))!.status).toBe('sent'));
  });

  it('does not publish an archived notification', async () => {
    const jobId = await seedJob(await seed({ archived: true }));

    await startWorker();

    await waitUntil(async () =>
      expect(await jobState(jobId)).toEqual({ status: 'failed', code: 'notification_gone' }),
    );
    expect(received).toEqual([]);
  });

  it('publishes read events only for items that changed, in order', async () => {
    const first = await seed();
    const second = await seed();
    await seed();
    const client = await startApi();

    await client.markAsRead({ notificationIds: [first] });
    await client.markAsRead({ notificationIds: [first] }); // already read: no event
    await client.markAsRead({ notificationIds: [first, second] });
    await client.markAllAsRead({ upTo: timestampNow() });
    await client.markAllAsRead({ upTo: timestampNow() }); // nothing left: no event

    await Promise.all(running.splice(0).map((component) => component.stop())); // flushes
    await waitUntil(() => expect(received.length).toBeGreaterThanOrEqual(3));

    expect(
      received.map(({ key, event }) => [key, event.type, event.notificationIds, event.unreadCount]),
    ).toEqual([
      [BUYER, 'notification.read', [first], 2],
      [BUYER, 'notification.read', [second], 1],
      [BUYER, 'notification.all_read', [], 0],
    ]);
    expect(new Set(received.map(({ event }) => event.eventId)).size).toBe(3);
  });

  it('still marks items read, without waiting, when Kafka is down', async () => {
    const id = await seed();
    const client = await startApi(['127.0.0.1:1']);

    const startedAt = Date.now();
    expect((await client.markAsRead({ notificationIds: [id] })).unreadCount).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(2_000);

    const stoppingAt = Date.now();
    await Promise.all(running.splice(0).map((component) => component.stop()));
    expect(Date.now() - stoppingAt).toBeLessThan(3_000);
  });

  it('schedules a retry of notification.created when Kafka is down', async () => {
    const jobId = await seedJob(await seed());

    await startWorker(['127.0.0.1:1']);

    await waitUntil(async () =>
      expect(await jobState(jobId)).toEqual({ status: 'retrying', code: 'kafka_unavailable' }),
    );
  });
});
