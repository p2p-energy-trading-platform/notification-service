import kafkaJavascript, { KafkaJS } from '@confluentinc/kafka-javascript';
import type { FastifyBaseLogger } from 'fastify';

import type { AppConfig } from '../config/types.js';
import type { DbClient } from '../infrastructure/database/client.js';
import { eventProcessingRetriesTotal, eventsConsumedTotal } from '../observability/metrics.js';
import type { Component } from '../roles.js';
import { createDecoders } from './decoders.js';
import { type DlqPublisher, toDlqMessage } from './dlq.js';
import type { SettingsLoader } from '../features/notifications/recipient.js';
import { createHandlers } from './handlers/index.js';
import type { HandlerRegistry } from './handlers/types.js';
import { createRecordProcessor } from './processor.js';
import { RetryBackoff } from './retry-backoff.js';
import type { ConsumedRecord } from './types.js';

const { CODES } = kafkaJavascript;

const PARTITIONS_CONSUMED_CONCURRENTLY = 4;

export interface KafkaConsumerOptions {
  config: AppConfig;
  log: FastifyBaseLogger;
  db: () => DbClient;
  handlers?: HandlerRegistry;
  loadSettings?: SettingsLoader;
}

function toRecord(topic: string, partition: number, message: KafkaJS.KafkaMessage): ConsumedRecord {
  const headers: Record<string, string> = {};

  if ('headers' in message && message.headers) {
    for (const [name, value] of Object.entries(message.headers)) {
      if (value !== undefined) {
        headers[name] = Array.isArray(value) ? value.map(String).join(',') : String(value);
      }
    }
  }

  return {
    topic,
    partition,
    offset: message.offset,
    key: message.key,
    value: message.value,
    headers,
  };
}

export function createKafkaConsumer(options: KafkaConsumerOptions): Component {
  const { config, log } = options;

  const kafka = new KafkaJS.Kafka({
    kafkaJS: { clientId: config.KAFKA_CLIENT_ID, brokers: config.KAFKA_BROKERS },
  });

  let joinedGroup = false;

  const consumer = kafka.consumer({
    kafkaJS: {
      groupId: config.KAFKA_GROUP_ID,
      autoCommit: false,
      fromBeginning: true,
    },
    // Join even if a topic does not exist yet (e.g. before the Matching Engine first publishes).
    'allow.auto.create.topics': true,
    rebalance_cb: (error: { code: number }) => {
      if (error.code === CODES.ERRORS.ERR__ASSIGN_PARTITIONS) {
        joinedGroup = true;
      }
    },
  });

  const producer = kafka.producer({ kafkaJS: { acks: -1 } });

  const dlq: DlqPublisher = {
    async publish(record, error) {
      await producer.send({
        topic: config.KAFKA_DLQ_TOPIC,
        messages: [toDlqMessage(record, error)],
      });

      log.warn(
        { topic: record.topic, partition: record.partition, offset: record.offset, err: error },
        'Record sent to DLQ',
      );
    },
  };

  const processRecord = createRecordProcessor({
    db: options.db,
    decoders: createDecoders(config),
    handlers: options.handlers ?? createHandlers(options.loadSettings),
    dlq,
  });

  const backoff = new RetryBackoff();
  const resumeTimers = new Set<NodeJS.Timeout>();

  async function eachMessage({ topic, partition, message, pause }: KafkaJS.EachMessagePayload) {
    const record = toRecord(topic, partition, message);
    const partitionKey = `${topic}:${partition}`;

    let result;

    try {
      result = await processRecord(record);
    } catch (error) {
      // Transient error (e.g. PostgreSQL down): pause only this partition and retry the same
      // record later. Throwing makes the client seek back to this offset.
      const delayMs = backoff.next(partitionKey);
      const resume = pause();
      const timer = setTimeout(() => {
        resumeTimers.delete(timer);
        resume();
      }, delayMs);
      resumeTimers.add(timer);

      eventProcessingRetriesTotal.inc({ topic });
      log.error(
        { topic, partition, offset: record.offset, delayMs, err: error },
        'Record processing failed, partition paused for retry',
      );

      throw error;
    }

    backoff.reset(partitionKey);

    await consumer.commitOffsets([
      { topic, partition, offset: (BigInt(record.offset) + 1n).toString() },
    ]);

    eventsConsumedTotal.inc({ topic, result });
  }

  return {
    role: 'consumer',

    readiness: {
      name: 'kafka',
      check: async () => joinedGroup,
    },

    async start() {
      await producer.connect();
      await consumer.connect();
      await consumer.subscribe({
        topics: [
          config.KAFKA_TRADE_EXECUTED_TOPIC,
          config.KAFKA_ORDER_ACCEPTED_TOPIC,
          config.KAFKA_ORDER_STATE_TOPIC,
        ],
      });

      await consumer.run({
        partitionsConsumedConcurrently: PARTITIONS_CONSUMED_CONCURRENTLY,
        eachMessage,
      });

      log.info({ groupId: config.KAFKA_GROUP_ID }, 'Kafka consumer started');
    },

    async stop() {
      for (const timer of resumeTimers) {
        clearTimeout(timer);
      }
      resumeTimers.clear();

      // Waits for in-flight records; each one commits its offset before it finishes.
      await consumer.disconnect();
      await producer.disconnect();
      joinedGroup = false;

      log.info('Kafka consumer stopped');
    },
  };
}
