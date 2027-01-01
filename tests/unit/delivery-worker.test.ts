import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { MAX_ATTEMPTS, retryDelayMs } from '../../src/delivery/backoff.js';
import { createChannelWorker } from '../../src/delivery/channel-worker.js';
import { DeliveryError } from '../../src/delivery/errors.js';
import type { DeliveryQueue } from '../../src/delivery/queue.js';
import type { ChannelSender, DeliveryJob } from '../../src/delivery/types.js';
import { testConfig } from '../fixtures/config.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

describe('retryDelayMs', () => {
  it.each([
    [1, 30 * SECOND],
    [2, 2 * MINUTE],
    [3, 8 * MINUTE],
    [4, 20 * MINUTE],
    [5, 30 * MINUTE],
    [9, 30 * MINUTE],
  ])('waits %i attempt(s) -> %i ms without jitter', (attempt, delay) => {
    expect(retryDelayMs(attempt, () => 0)).toBe(delay);
  });

  it('adds at most 20% jitter', () => {
    expect(retryDelayMs(1, () => 0.999_999)).toBe(36 * SECOND);
    expect(retryDelayMs(1, () => 0.5)).toBe(33 * SECOND);
  });

  it('allows 6 attempts in total', () => {
    expect(MAX_ATTEMPTS).toBe(6);
  });
});

function job(attempts = 1): DeliveryJob {
  return {
    id: 'job-1',
    notificationId: 'n-1',
    userId: 'u-1',
    channel: 'push',
    priority: 50,
    attempts,
  };
}

function fakeQueue(jobs: DeliveryJob[]) {
  let claimed = false;

  return {
    claim: vi.fn<DeliveryQueue['claim']>(async () => {
      if (claimed) {
        return [];
      }
      claimed = true;
      return jobs;
    }),
    markSent: vi.fn<DeliveryQueue['markSent']>(async () => undefined),
    markSkipped: vi.fn<DeliveryQueue['markSkipped']>(async () => undefined),
    markDelayed: vi.fn<DeliveryQueue['markDelayed']>(async () => undefined),
    markRetry: vi.fn<DeliveryQueue['markRetry']>(async () => undefined),
    markFailed: vi.fn<DeliveryQueue['markFailed']>(async () => undefined),
  };
}

async function runOnce(send: ChannelSender['send'], jobs: DeliveryJob[]) {
  const queue = fakeQueue(jobs);
  const worker = createChannelWorker({
    sender: { channel: 'push', send },
    queue,
    log,
    pollIntervalMs: 10,
    random: () => 0,
  });

  worker.start();
  await vi.waitFor(() => expect(queue.claim.mock.calls.length).toBeGreaterThan(1));
  await worker.stop();

  return queue;
}

describe('createChannelWorker', () => {
  it('marks a job sent with the provider message id', async () => {
    const queue = await runOnce(async () => ({ providerMessageId: 'ticket-1' }), [job()]);

    expect(queue.claim).toHaveBeenCalledWith('push', 10, 60);
    expect(queue.markSent).toHaveBeenCalledWith(job(), 'ticket-1');
  });

  it('marks a job skipped with its reason, without sending or retrying', async () => {
    const queue = await runOnce(async () => ({ skipReason: 'email_unverified' }), [job()]);

    expect(queue.markSkipped).toHaveBeenCalledWith(job(), 'email_unverified');
    expect(queue.markSent).not.toHaveBeenCalled();
    expect(queue.markRetry).not.toHaveBeenCalled();
  });

  it('delays a job until the given time, without sending or retrying', async () => {
    const until = new Date('2027-01-02T01:30:00Z');
    const queue = await runOnce(async () => ({ delayUntil: until }), [job()]);

    expect(queue.markDelayed).toHaveBeenCalledWith(job(), until);
    expect(queue.markSent).not.toHaveBeenCalled();
    expect(queue.markRetry).not.toHaveBeenCalled();
  });

  it('retries a temporary error with backoff', async () => {
    const queue = await runOnce(async () => {
      throw new DeliveryError('Expo returned 503', {
        permanent: false,
        code: 'provider_unavailable',
      });
    }, [job(2)]);

    expect(queue.markRetry).toHaveBeenCalledWith(
      job(2),
      2 * MINUTE,
      'provider_unavailable',
      'Expo returned 503',
    );
  });

  it('treats an unknown error as temporary', async () => {
    const queue = await runOnce(async () => {
      throw new Error('socket hang up');
    }, [job()]);

    expect(queue.markRetry).toHaveBeenCalledWith(job(), 30 * SECOND, 'unknown', 'socket hang up');
  });

  it('fails a permanent error immediately', async () => {
    const queue = await runOnce(async () => {
      throw new DeliveryError('Device not registered', { permanent: true, code: 'invalid_token' });
    }, [job()]);

    expect(queue.markFailed).toHaveBeenCalledWith(job(), 'invalid_token', 'Device not registered');
    expect(queue.markRetry).not.toHaveBeenCalled();
  });

  it('fails a temporary error on the last attempt', async () => {
    const queue = await runOnce(async () => {
      throw new Error('timeout');
    }, [job(MAX_ATTEMPTS)]);

    expect(queue.markFailed).toHaveBeenCalledWith(job(MAX_ATTEMPTS), 'unknown', 'timeout');
    expect(queue.markRetry).not.toHaveBeenCalled();
  });

  it('wakes up before the poll interval when woken', async () => {
    const queue = fakeQueue([]);
    const worker = createChannelWorker({
      sender: { channel: 'push', send: async () => ({}) },
      queue,
      log,
      pollIntervalMs: 60_000,
    });

    worker.start();
    await vi.waitFor(() => expect(queue.claim).toHaveBeenCalledTimes(1));

    worker.wake();
    await vi.waitFor(() => expect(queue.claim).toHaveBeenCalledTimes(2));

    await worker.stop();
  });

  it('keeps running when the database is down', async () => {
    const queue = fakeQueue([]);
    queue.claim.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const worker = createChannelWorker({
      sender: { channel: 'push', send: async () => ({}) },
      queue,
      log,
      pollIntervalMs: 10,
    });

    worker.start();
    await vi.waitFor(() => expect(queue.claim.mock.calls.length).toBeGreaterThan(2));
    await worker.stop();
  });
});
