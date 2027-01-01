import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import {
  createUserRateLimiter,
  type LimitedChannel,
  rateLimitKey,
} from '../../src/delivery/rate-limit.js';
import { createRedisClient, type RedisClient } from '../../src/infrastructure/redis/client.js';
import { testConfig } from '../fixtures/config.js';
import { BUYER, SELLER } from '../fixtures/events.js';
import { startRedis, type TestRedis } from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

let redisContainer: TestRedis;
let redis: RedisClient;

beforeAll(async () => {
  redisContainer = await startRedis();
  redis = createRedisClient({ url: redisContainer.url });
  await redis.connect();
});

afterAll(async () => {
  await redis?.close();
  await redisContainer?.container.stop();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await redis.flushAll();
});

const limiter = () => createUserRateLimiter({ redis: () => redis, log });

async function checkTimes(times: number, channel: LimitedChannel, userId = SELLER) {
  const rate = limiter();
  const results = [];
  for (let i = 0; i < times; i += 1) results.push(await rate.check(userId, channel, 'trading'));
  return results;
}

// The key of the current window, using Redis' clock like the script does.
async function windowKey(channel: LimitedChannel, name: string, seconds: number) {
  const [now] = (await redis.sendCommand(['TIME'])) as string[];
  return `${rateLimitKey(channel, SELLER)}:${name}:${Math.floor(Number(now) / seconds)}`;
}

// When the current window ends, e.g. the next full minute.
async function windowEnd(seconds: number) {
  const [now] = (await redis.sendCommand(['TIME'])) as string[];
  return new Date((Math.floor(Number(now) / seconds) + 1) * seconds * 1_000);
}

describe('user rate limits (real Redis)', () => {
  it.each([
    ['push', 10, 'minute'],
    ['email', 5, '10min'],
    ['realtime', 30, 'minute'],
  ] as const)('allows %s up to %i and then blocks it', async (channel, max, window) => {
    const results = await checkTimes(max + 1, channel);
    const seconds = window === '10min' ? 600 : 60;

    expect(results.slice(0, max).every((result) => result.allowed)).toBe(true);
    expect(results[max]).toEqual({ allowed: false, window, resetAt: await windowEnd(seconds) });
  });

  it('blocks push at 60 an hour even when the minute has room', async () => {
    await redis.set(await windowKey('push', 'hour', 3_600), '60');

    expect(await limiter().check(SELLER, 'push', 'trading')).toEqual({
      allowed: false,
      window: 'hour',
      resetAt: await windowEnd(3_600),
    });
  });

  it('blocks email at 30 a day', async () => {
    await redis.set(await windowKey('email', 'day', 86_400), '30');

    expect(await limiter().check(SELLER, 'email', 'trading')).toEqual({
      allowed: false,
      window: 'day',
      resetAt: await windowEnd(86_400), // next 00:00 UTC
    });
  });

  it('gives the latest reset when several windows are full', async () => {
    await checkTimes(5, 'email'); // fills the 10 minutes
    await redis.set(await windowKey('email', 'day', 86_400), '30');

    expect(await limiter().check(SELLER, 'email', 'trading')).toMatchObject({
      window: 'day',
      resetAt: await windowEnd(86_400),
    });
  });

  it('does not count a blocked send', async () => {
    await checkTimes(15, 'push'); // 10 allowed, 5 blocked

    expect(await redis.get(await windowKey('push', 'hour', 3_600))).toBe('10');
  });

  it('lets the counters expire with their window', async () => {
    await checkTimes(1, 'push');

    expect(await redis.ttl(await windowKey('push', 'minute', 60))).toBeLessThanOrEqual(60);
    expect(await redis.ttl(await windowKey('push', 'hour', 3_600))).toBeGreaterThan(3_500);
  });

  it('never limits security', async () => {
    await checkTimes(10, 'push');
    const rate = limiter();

    for (let i = 0; i < 20; i += 1) {
      expect(await rate.check(SELLER, 'push', 'security')).toEqual({ allowed: true });
    }
    expect(await rate.check(SELLER, 'push', 'trading')).toMatchObject({ allowed: false });
  });

  it('keeps users and channels apart', async () => {
    await checkTimes(10, 'push', SELLER);

    expect(await limiter().check(BUYER, 'push', 'trading')).toEqual({ allowed: true });
    expect(await limiter().check(SELLER, 'realtime', 'trading')).toEqual({ allowed: true });
  });

  it('counts correctly when many workers check at once', async () => {
    const rate = limiter();
    const results = await Promise.all(
      Array.from({ length: 25 }, () => rate.check(SELLER, 'push', 'trading')),
    );

    expect(results.filter((result) => result.allowed)).toHaveLength(10);
  });

  it('allows sending and warns when Redis is down', async () => {
    const offline = createRedisClient({ url: 'redis://127.0.0.1:1' }); // never connected
    const warn = vi.spyOn(log, 'warn');

    try {
      const rate = createUserRateLimiter({ redis: () => offline, log });

      expect(await rate.check(SELLER, 'push', 'trading')).toEqual({ allowed: true });
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'push' }),
        'Rate limit check failed; sending anyway',
      );
    } finally {
      offline.destroy();
    }
  });
});
