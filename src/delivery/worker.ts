import type { FastifyBaseLogger } from 'fastify';
import type postgres from 'postgres';

import { DELIVERY_NOTIFY_CHANNEL } from '../features/notifications/create.js';
import { createStuckJobsReaper } from '../jobs/stuck-jobs-reaper.js';
import type { Component } from '../roles.js';
import { createChannelWorker } from './channel-worker.js';
import { createDeliveryQueue } from './queue.js';
import type { ChannelSender } from './types.js';

export interface DeliveryWorkerOptions {
  log: FastifyBaseLogger;
  db: () => postgres.Sql;
  senders: readonly ChannelSender[];
  pollIntervalMs?: number;
  batchSize?: number;
  lockSeconds?: number;
  reaperIntervalMs?: number;
}

export function createDeliveryWorker(options: DeliveryWorkerOptions): Component {
  const { log } = options;
  const queue = createDeliveryQueue(options.db);

  const workers = options.senders.map((sender) =>
    createChannelWorker({
      sender,
      queue,
      log,
      ...(options.pollIntervalMs !== undefined && { pollIntervalMs: options.pollIntervalMs }),
      ...(options.batchSize !== undefined && { batchSize: options.batchSize }),
      ...(options.lockSeconds !== undefined && { lockSeconds: options.lockSeconds }),
    }),
  );

  const reaper = createStuckJobsReaper({
    db: options.db,
    log,
    ...(options.reaperIntervalMs !== undefined && { intervalMs: options.reaperIntervalMs }),
  });

  let listener: postgres.ListenMeta | undefined;

  return {
    role: 'worker',

    async start() {
      // The consumer sends NOTIFY after each commit; polling covers a lost notification.
      listener = await options.db().listen(DELIVERY_NOTIFY_CHANNEL, () => {
        for (const worker of workers) {
          worker.wake();
        }
      });

      for (const worker of workers) {
        worker.start();
      }
      reaper.start();

      log.info(
        { channels: options.senders.map((sender) => sender.channel) },
        'Delivery worker started',
      );
    },

    async stop() {
      // In-flight sends finish and record their result before PostgreSQL closes.
      await Promise.all(workers.map((worker) => worker.stop()));
      await reaper.stop();
      await listener?.unlisten();

      log.info('Delivery worker stopped');
    },
  };
}
