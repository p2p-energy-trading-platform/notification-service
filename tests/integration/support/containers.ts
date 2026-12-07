import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { KafkaJS } from '@confluentinc/kafka-javascript';
import { KafkaContainer, type StartedKafkaContainer } from '@testcontainers/kafka';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import postgres from 'postgres';

const MIGRATIONS_DIR = 'src/infrastructure/database/migrations';

// Applies the "-- +goose Up" part of every migration, so the tests do not need goose installed.
async function migrate(sql: postgres.Sql): Promise<void> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .toSorted();

  for (const file of files) {
    const content = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    const up = content
      .split('-- +goose Down')[0]!
      .split('-- +goose Up')[1]!
      .replaceAll(/-- \+goose Statement(Begin|End)/g, '');

    await sql.unsafe(up);
  }
}

export interface TestPostgres {
  container: StartedPostgreSqlContainer;
  url: string;
  sql: postgres.Sql;
}

export async function startPostgres(): Promise<TestPostgres> {
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  const url = container.getConnectionUri();

  const admin = postgres(url, { onnotice: () => {} });
  await admin`CREATE SCHEMA notification_data`;
  await admin.end();

  const sql = postgres(url, {
    onnotice: () => {},
    connection: { search_path: 'notification_data' },
  });
  await migrate(sql);

  return { container, url, sql };
}

export interface TestRedis {
  container: StartedRedisContainer;
  url: string;
}

export async function startRedis(): Promise<TestRedis> {
  const container = await new RedisContainer('redis:7-alpine').start();

  return { container, url: container.getConnectionUrl() };
}

export interface TestKafka {
  container: StartedKafkaContainer;
  brokers: string[];
  kafka: KafkaJS.Kafka;
  admin: KafkaJS.Admin;
}

export async function startKafka(): Promise<TestKafka> {
  const container = await new KafkaContainer('confluentinc/cp-kafka:7.7.0').withKraft().start();
  const brokers = [`${container.getHost()}:${container.getMappedPort(9093)}`];

  const kafka = new KafkaJS.Kafka({ kafkaJS: { brokers, logLevel: KafkaJS.logLevel.NOTHING } });
  const admin = kafka.admin();
  await admin.connect();

  return { container, brokers, kafka, admin };
}

// Next offset the group will read (= number of committed records on a 1-partition topic).
export async function committedOffset(
  admin: KafkaJS.Admin,
  groupId: string,
  topic: string,
): Promise<number> {
  const [result] = await admin.fetchOffsets({ groupId, topics: [topic] });

  return Number(result?.partitions[0]?.offset ?? -1);
}
