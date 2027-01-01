import type { FastifyBaseLogger } from 'fastify';

import { deliveriesTotal } from '../observability/metrics.js';
import { MAX_ATTEMPTS, retryDelayMs } from './backoff.js';
import { DeliveryError } from './errors.js';
import type { DeliveryQueue } from './queue.js';
import type { ChannelSender, DeliveryJob } from './types.js';

export interface ChannelWorkerOptions {
  sender: ChannelSender;
  queue: DeliveryQueue;
  log: FastifyBaseLogger;
  batchSize?: number;
  pollIntervalMs?: number;
  lockSeconds?: number;
  random?: () => number;
}

export interface ChannelWorker {
  start(): void;
  wake(): void;
  stop(): Promise<void>;
}

// Claims and sends jobs for one channel. Each channel has its own loop, so a slow provider
// only delays its own channel.
export function createChannelWorker(options: ChannelWorkerOptions): ChannelWorker {
  const { sender, queue, log } = options;
  const { channel } = sender;
  const batchSize = options.batchSize ?? 10;
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const lockSeconds = options.lockSeconds ?? 60;

  const state = { running: false };
  let loop: Promise<void> | undefined;
  let woken = false;
  let endSleep: (() => void) | undefined;

  function sleep(ms: number): Promise<void> {
    if (woken) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);

      function done() {
        clearTimeout(timer);
        endSleep = undefined;
        resolve();
      }

      endSleep = done;
    });
  }

  async function deliver(job: DeliveryJob): Promise<void> {
    try {
      const result = await sender.send(job);

      if (result.skipReason !== undefined) {
        await queue.markSkipped(job, result.skipReason);
        deliveriesTotal.inc({ channel, result: 'skipped' });
        log.debug({ channel, jobId: job.id, reason: result.skipReason }, 'Delivery skipped');
        return;
      }

      if (result.delayUntil !== undefined) {
        await queue.markDelayed(job, result.delayUntil);
        deliveriesTotal.inc({ channel, result: 'delayed' });
        log.debug({ channel, jobId: job.id, until: result.delayUntil }, 'Delivery delayed');
        return;
      }

      await queue.markSent(job, result.providerMessageId);
      deliveriesTotal.inc({ channel, result: 'sent' });
      return;
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }

      const permanent = error instanceof DeliveryError && error.permanent;
      const code = error instanceof DeliveryError ? error.code : 'unknown';

      if (permanent || job.attempts >= MAX_ATTEMPTS) {
        await queue.markFailed(job, code, error.message);
        deliveriesTotal.inc({ channel, result: 'failed' });
        log.warn(
          { channel, jobId: job.id, attempts: job.attempts, code, err: error },
          'Delivery failed',
        );
        return;
      }

      await queue.markRetry(job, retryDelayMs(job.attempts, options.random), code, error.message);
      deliveriesTotal.inc({ channel, result: 'retried' });
      log.info(
        { channel, jobId: job.id, attempts: job.attempts, code },
        'Delivery will be retried',
      );
    }
  }

  async function run(): Promise<void> {
    while (state.running) {
      woken = false;
      let claimed = 0;

      try {
        const jobs = await queue.claim(channel, batchSize, lockSeconds);
        claimed = jobs.length;

        for (const result of await Promise.allSettled(jobs.map(deliver))) {
          if (result.status === 'rejected') {
            log.error({ channel, err: result.reason }, 'Could not record delivery result');
          }
        }
      } catch (error) {
        claimed = 0;
        log.error({ channel, err: error }, 'Could not claim delivery jobs');
      }

      if (claimed === 0 && state.running) {
        await sleep(pollIntervalMs);
      }
    }
  }

  return {
    start() {
      state.running = true;
      loop = run();
    },

    wake() {
      woken = true;
      endSleep?.();
    },

    async stop() {
      state.running = false;
      endSleep?.();
      await loop;
    },
  };
}
