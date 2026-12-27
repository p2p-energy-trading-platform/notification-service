import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createRedisClient, type RedisClient } from '../../src/infrastructure/redis/client.js';
import { createPushRateLimiter } from '../../src/infrastructure/push/rate-limiter.js';
import { startRedis, type TestRedis } from './support/containers.js';

let redis: TestRedis;
let client: RedisClient;

beforeAll(async () => {
  redis = await startRedis();
  client = createRedisClient({ url: redis.url });
  await client.connect();
});

afterAll(async () => {
  await client?.quit();
  await redis?.container.stop();
});

beforeEach(async () => {
  await client.flushAll();
});

const limiter = (maxPerSecond: number) =>
  createPushRateLimiter({ redis: () => client, maxPerSecond });

// The second (from Redis' clock) in which each acquire finished.
async function acquireAll(counts: number[], maxPerSecond: number): Promise<number[]> {
  const shared = limiter(maxPerSecond);

  return Promise.all(
    counts.map(async (count) => {
      await shared.acquire(count);
      const [seconds] = await client.time();
      return Number(seconds);
    }),
  );
}

describe('push rate limiter', () => {
  it('lets messages through at once while under the limit', async () => {
    const started = Date.now();

    await limiter(500).acquire(100);
    await limiter(500).acquire(100);

    expect(Date.now() - started).toBeLessThan(500);
  });

  it('never lets more than the limit through in one second, across workers', async () => {
    const workers = [limiter(300), limiter(300), limiter(300)]; // three workers, one Redis
    const sentPerSecond = new Map<number, number>();

    await Promise.all(
      workers.flatMap((worker) =>
        [100, 100, 100].map(async (count) => {
          await worker.acquire(count);
          const [seconds] = await client.time();
          sentPerSecond.set(Number(seconds), (sentPerSecond.get(Number(seconds)) ?? 0) + count);
        }),
      ),
    );

    const total = [...sentPerSecond.values()].reduce((sum, n) => sum + n, 0);
    expect(total).toBe(900);
    expect(Math.max(...sentPerSecond.values())).toBeLessThanOrEqual(300);
    expect(sentPerSecond.size).toBeGreaterThanOrEqual(3); // 900 at 300/s needs at least 3 seconds
  }, 15_000);

  it('makes the extra messages wait for the next second', async () => {
    const seconds = await acquireAll([100, 100], 100);

    expect(new Set(seconds).size).toBe(2);
  }, 10_000);

  it('cleans up its counters', async () => {
    await limiter(500).acquire(10);

    const [key] = await client.keys('push:rate:*');
    expect(await client.pTTL(key!)).toBeGreaterThan(0);
  });

  it('refuses a chunk bigger than the limit', async () => {
    await expect(limiter(100).acquire(101)).rejects.toThrow(RangeError);
  });
});
