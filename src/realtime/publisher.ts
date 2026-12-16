import { setTimeout as delay } from 'node:timers/promises';

import { toBinary } from '@bufbuild/protobuf';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import {
  type RealtimeUserEvent,
  RealtimeUserEventSchema,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import type { FastifyBaseLogger } from 'fastify';

import type { AppConfig } from '../config/types.js';
import { realtimeEventsTotal } from '../observability/metrics.js';
import type { Component } from '../roles.js';

const TIMEOUT_MS = 3_000;
const STOP_TIMEOUT_MS = 2_000;

export interface RealtimePublisher {
  publish(event: RealtimeUserEvent): Promise<void>;
}

export interface KafkaRealtimePublisher extends RealtimePublisher {
  start(): void;
  stop(): Promise<void>;
}

export interface RealtimePublisherOptions {
  config: AppConfig;
  log: FastifyBaseLogger;
}

export function createRealtimePublisher(options: RealtimePublisherOptions): KafkaRealtimePublisher {
  const { config, log } = options;

  const kafka = new KafkaJS.Kafka({
    kafkaJS: { clientId: config.KAFKA_CLIENT_ID, brokers: config.KAFKA_BROKERS },
  });

  const producer = kafka.producer({
    kafkaJS: { acks: -1 },
    'message.timeout.ms': TIMEOUT_MS,
  });

  let connection: Promise<void> | undefined;
  const pending = new Set<Promise<void>>();

  // A failed connection is retried by the next publish.
  function connect(): Promise<void> {
    connection ??= producer.connect().catch((error: unknown) => {
      connection = undefined;
      throw error;
    });

    return connection;
  }

  async function connectInTime(): Promise<void> {
    const timer = new AbortController();

    try {
      await Promise.race([
        connect(),
        delay(TIMEOUT_MS, undefined, { signal: timer.signal }).then(() => {
          throw new Error('Kafka producer is not connected');
        }),
      ]);
    } finally {
      timer.abort();
    }
  }

  async function send(event: RealtimeUserEvent): Promise<void> {
    try {
      await connectInTime();
      await producer.send({
        topic: config.KAFKA_USER_EVENTS_TOPIC,
        messages: [
          {
            key: event.userId, // keeps one user's events in order
            value: Buffer.from(toBinary(RealtimeUserEventSchema, event)),
          },
        ],
      });
      realtimeEventsTotal.inc({ type: event.type, result: 'published' });
    } catch (error) {
      realtimeEventsTotal.inc({ type: event.type, result: 'failed' });
      throw error;
    }
  }

  return {
    // Does not wait for Kafka, so the inbox API still starts when Kafka is down.
    start() {
      connect().catch((error: unknown) =>
        log.warn({ err: error }, 'Realtime producer not connected yet'),
      );
    },

    async publish(event) {
      const sending = send(event);
      pending.add(sending);

      try {
        await sending;
      } finally {
        pending.delete(sending);
      }
    },

    // Waits for events that are still being sent, up to STOP_TIMEOUT_MS.
    async stop() {
      const deadline = delay(STOP_TIMEOUT_MS);

      await Promise.race([Promise.allSettled(pending), deadline]);

      const disconnected = producer
        .disconnect()
        .catch((error: unknown) => log.warn({ err: error }, 'Realtime producer did not close'));

      await Promise.race([disconnected, deadline]);
    },
  };
}

// Connects the publisher before the component starts and closes it after the component stops.
export function withPublisher(component: Component, publisher: KafkaRealtimePublisher): Component {
  return {
    ...component,

    async start() {
      publisher.start();
      await component.start();
    },

    async stop() {
      await component.stop();
      await publisher.stop();
    },
  };
}
