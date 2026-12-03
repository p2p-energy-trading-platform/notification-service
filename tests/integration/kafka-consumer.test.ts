import { randomUUID } from 'node:crypto';

import type { KafkaJS } from '@confluentinc/kafka-javascript';
import { OrderUpdateType } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_update_events_pb';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createKafkaConsumer } from '../../src/consumer/kafka-consumer.js';
import type { DbClient } from '../../src/infrastructure/database/client.js';
import type { Component } from '../../src/roles.js';
import { testConfig } from '../fixtures/config.js';
import { orderAcceptedBytes, orderUpdatedBytes, tradeExecutedBytes } from '../fixtures/events.js';
import {
  committedOffset,
  startKafka,
  startPostgres,
  type TestKafka,
  type TestPostgres,
} from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

let pg: TestPostgres;
let kafka: TestKafka;
let producer: KafkaJS.Producer;
const running: Component[] = [];

beforeAll(async () => {
  [pg, kafka] = await Promise.all([startPostgres(), startKafka()]);
  producer = kafka.kafka.producer();
  await producer.connect();
});

afterAll(async () => {
  await producer?.disconnect();
  await kafka?.admin.disconnect();
  await pg?.sql.end();
  await Promise.all([pg?.container.stop(), kafka?.container.stop()]);
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((component) => component.stop()));
  await pg.sql`TRUNCATE notifications CASCADE`;
});

async function setup() {
  const id = randomUUID().slice(0, 8);
  const config = testConfig({
    KAFKA_BROKERS: kafka.brokers.join(','),
    KAFKA_GROUP_ID: `notification-service-${id}`,
    KAFKA_TRADE_EXECUTED_TOPIC: `trade.executed.${id}`,
    KAFKA_ORDER_ACCEPTED_TOPIC: `order.accepted.${id}`,
    KAFKA_ORDER_STATE_TOPIC: `order.state.${id}`,
    KAFKA_DLQ_TOPIC: `notification.dlq.${id}`,
  });

  await kafka.admin.createTopics({
    topics: [
      config.KAFKA_TRADE_EXECUTED_TOPIC,
      config.KAFKA_ORDER_ACCEPTED_TOPIC,
      config.KAFKA_ORDER_STATE_TOPIC,
      config.KAFKA_DLQ_TOPIC,
    ].map((topic) => ({ topic, numPartitions: 1 })),
  });

  return config;
}

async function startConsumer(config: ReturnType<typeof testConfig>, db: () => DbClient) {
  const consumer = createKafkaConsumer({ config, log, db });
  running.push(consumer);
  await consumer.start();

  return consumer;
}

async function stopConsumer(consumer: Component) {
  running.splice(running.indexOf(consumer), 1);
  await consumer.stop();
}

async function send(topic: string, value: Buffer) {
  await producer.send({ topic, messages: [{ value }] });
}

async function notificationCount(): Promise<number> {
  const [row] = await pg.sql<{ count: string }[]>`SELECT count(*) FROM notifications`;
  return Number(row?.count);
}

const waitUntil = (check: () => Promise<void> | void) =>
  vi.waitFor(check, { timeout: 60_000, interval: 250 });

describe('Kafka consumer (real PostgreSQL and Kafka)', () => {
  it('creates exactly two inbox rows when the same TradeExecuted is published twice', async () => {
    const config = await setup();
    const db = postgres(pg.url, { connection: { search_path: 'notification_data' } });

    await send(config.KAFKA_TRADE_EXECUTED_TOPIC, tradeExecutedBytes());
    await send(config.KAFKA_TRADE_EXECUTED_TOPIC, tradeExecutedBytes());
    await startConsumer(config, () => db);

    await waitUntil(async () =>
      expect(
        await committedOffset(
          kafka.admin,
          config.KAFKA_GROUP_ID,
          config.KAFKA_TRADE_EXECUTED_TOPIC,
        ),
      ).toBe(2),
    );
    expect(await notificationCount()).toBe(2);

    await db.end();
  });

  it('creates order.placed from order.accepted', async () => {
    const config = await setup();
    const db = postgres(pg.url, { connection: { search_path: 'notification_data' } });

    await send(config.KAFKA_ORDER_ACCEPTED_TOPIC, orderAcceptedBytes());
    await startConsumer(config, () => db);

    await waitUntil(async () => {
      const rows = await pg.sql<{ type: string }[]>`SELECT type FROM notifications`;
      expect(rows).toEqual([{ type: 'order.placed' }]);
    });

    await db.end();
  });

  it('creates no duplicate when it crashes after the DB commit but before the offset commit', async () => {
    const config = await setup();
    const realDb = postgres(pg.url, { connection: { search_path: 'notification_data' } });

    let crashed = false;
    const crashingDb = new Proxy(realDb, {
      get(target, property, receiver) {
        if (property !== 'begin') {
          return Reflect.get(target, property, receiver);
        }

        return async (fn: (tx: postgres.TransactionSql) => Promise<unknown>) => {
          const result = await target.begin(fn);

          if (!crashed) {
            crashed = true;
            throw new Error('simulated crash after DB commit');
          }

          return result;
        };
      },
    });

    await send(config.KAFKA_TRADE_EXECUTED_TOPIC, tradeExecutedBytes());

    const first = await startConsumer(config, () => crashingDb);
    await waitUntil(() => expect(crashed).toBe(true));
    await stopConsumer(first);

    expect(await notificationCount()).toBe(2);
    expect(
      await committedOffset(kafka.admin, config.KAFKA_GROUP_ID, config.KAFKA_TRADE_EXECUTED_TOPIC),
    ).toBeLessThan(1);

    // Restart: same group, so Kafka delivers the same record again.
    await startConsumer(config, () => realDb);
    await waitUntil(async () =>
      expect(
        await committedOffset(
          kafka.admin,
          config.KAFKA_GROUP_ID,
          config.KAFKA_TRADE_EXECUTED_TOPIC,
        ),
      ).toBe(1),
    );

    expect(await notificationCount()).toBe(2);
    await realDb.end();
  });

  it('sends an undecodable record to the DLQ with headers and keeps consuming', async () => {
    const config = await setup();
    const db = postgres(pg.url, { connection: { search_path: 'notification_data' } });

    const dlqMessages: KafkaJS.KafkaMessage[] = [];
    const dlqReader = kafka.kafka.consumer({
      kafkaJS: { groupId: `dlq-reader-${config.KAFKA_GROUP_ID}`, fromBeginning: true },
    });
    await dlqReader.connect();
    await dlqReader.subscribe({ topics: [config.KAFKA_DLQ_TOPIC] });
    await dlqReader.run({ eachMessage: async ({ message }) => void dlqMessages.push(message) });

    await send(config.KAFKA_TRADE_EXECUTED_TOPIC, Buffer.from([0xff, 0xff, 0xff]));
    await send(config.KAFKA_TRADE_EXECUTED_TOPIC, tradeExecutedBytes());

    await startConsumer(config, () => db);

    await waitUntil(() => expect(dlqMessages).toHaveLength(1));
    await waitUntil(async () => expect(await notificationCount()).toBe(2));

    const headers = Object.fromEntries(
      Object.entries(dlqMessages[0]!.headers ?? {}).map(([name, value]) => [name, String(value)]),
    );
    expect(headers).toMatchObject({
      'x-source-topic': config.KAFKA_TRADE_EXECUTED_TOPIC,
      'x-source-partition': '0',
      'x-source-offset': '0',
    });
    expect(headers['x-error']).toContain('decode');
    expect(dlqMessages[0]!.value).toEqual(Buffer.from([0xff, 0xff, 0xff]));

    await dlqReader.disconnect();
    await db.end();
  });

  it('pauses and retries while PostgreSQL is down, without skipping the record', async () => {
    const config = await setup();
    const goodDb = postgres(pg.url, { connection: { search_path: 'notification_data' } });
    const downDb = postgres('postgres://x:x@127.0.0.1:1/x', { connect_timeout: 1, max: 1 });

    let databaseUp = false;
    await send(config.KAFKA_TRADE_EXECUTED_TOPIC, tradeExecutedBytes());
    await startConsumer(config, () => (databaseUp ? goodDb : downDb));

    // Give it time to fail and retry at least once.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect(await notificationCount()).toBe(0);
    expect(
      await committedOffset(kafka.admin, config.KAFKA_GROUP_ID, config.KAFKA_TRADE_EXECUTED_TOPIC),
    ).toBeLessThan(1);

    databaseUp = true;

    await waitUntil(async () => expect(await notificationCount()).toBe(2));
    await waitUntil(async () =>
      expect(
        await committedOffset(
          kafka.admin,
          config.KAFKA_GROUP_ID,
          config.KAFKA_TRADE_EXECUTED_TOPIC,
        ),
      ).toBe(1),
    );

    await Promise.all([goodDb.end(), downDb.end()]);
  });

  it('skips an event type without a handler and commits its offset', async () => {
    const config = await setup();
    const db = postgres(pg.url, { connection: { search_path: 'notification_data' } });

    await send(config.KAFKA_ORDER_STATE_TOPIC, orderUpdatedBytes(OrderUpdateType.UPDATED));
    await startConsumer(config, () => db);

    await waitUntil(async () =>
      expect(
        await committedOffset(kafka.admin, config.KAFKA_GROUP_ID, config.KAFKA_ORDER_STATE_TOPIC),
      ).toBe(1),
    );
    expect(await notificationCount()).toBe(0);

    await db.end();
  });
});
