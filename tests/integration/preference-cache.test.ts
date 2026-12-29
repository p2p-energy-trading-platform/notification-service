import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createPreferenceCache, preferenceCacheKey } from '../../src/features/preferences/cache.js';
import { updatePreferences } from '../../src/features/preferences/preferences.js';
import { unsubscribeByToken } from '../../src/features/unsubscribe/unsubscribe.js';
import { createRedisClient, type RedisClient } from '../../src/infrastructure/redis/client.js';
import { testConfig, testUnsubscribeTokens } from '../fixtures/config.js';
import { SELLER } from '../fixtures/events.js';
import {
  startPostgres,
  startRedis,
  type TestPostgres,
  type TestRedis,
} from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

let pg: TestPostgres;
let redisContainer: TestRedis;
let redis: RedisClient;

beforeAll(async () => {
  [pg, redisContainer] = await Promise.all([startPostgres(), startRedis()]);
  redis = createRedisClient({ url: redisContainer.url });
  await redis.connect();
});

afterAll(async () => {
  await redis?.close();
  await redisContainer?.container.stop();
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await redis.flushAll();
  await pg.sql`TRUNCATE notification_preferences, notification_settings`;
});

const cache = () => createPreferenceCache({ redis: () => redis, log });

async function setTradingEmailInDb(enabled: boolean) {
  await pg.sql`
    INSERT INTO notification_preferences (user_id, category, channel, enabled)
    VALUES (${SELLER}, 'trading', 'email', ${enabled})
    ON CONFLICT (user_id, category, channel) DO UPDATE SET enabled = EXCLUDED.enabled
  `;
}

const tradingEmail = { category: 'trading', channel: 'email' } as const;

describe('preference cache (real PostgreSQL and Redis)', () => {
  it('reads from Redis after the first read', async () => {
    const prefs = cache();
    await setTradingEmailInDb(true);

    expect((await prefs.load(pg.sql, SELLER)).overrides).toEqual([
      { ...tradingEmail, enabled: true },
    ]);

    await setTradingEmailInDb(false);
    expect((await prefs.load(pg.sql, SELLER)).overrides).toEqual([
      { ...tradingEmail, enabled: true },
    ]);
  });

  it('keeps the copy for 10 minutes', async () => {
    await cache().load(pg.sql, SELLER);

    const ttl = await redis.ttl(preferenceCacheKey(SELLER));
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);
  });

  it('is cleared when the user updates preferences', async () => {
    const prefs = cache();
    await prefs.load(pg.sql, SELLER);

    await updatePreferences(
      pg.sql,
      SELLER,
      { preferences: [{ ...tradingEmail, enabled: true }], timeZone: 'Europe/London' },
      prefs,
    );

    expect(await redis.exists(preferenceCacheKey(SELLER))).toBe(0);
    expect(await prefs.load(pg.sql, SELLER)).toEqual({
      overrides: [{ ...tradingEmail, enabled: true }],
      locale: 'en',
      timeZone: 'Europe/London',
    });
  });

  it('is cleared when the user unsubscribes from an email', async () => {
    const prefs = cache();
    await setTradingEmailInDb(true);
    await prefs.load(pg.sql, SELLER);

    const tokens = testUnsubscribeTokens();
    await unsubscribeByToken(
      pg.sql,
      tokens,
      tokens.create({ userId: SELLER, category: 'trading' }),
      prefs,
    );

    expect((await prefs.load(pg.sql, SELLER)).overrides).toEqual([
      { ...tradingEmail, enabled: false },
    ]);
  });

  it('ignores broken data in Redis and reads the database', async () => {
    await setTradingEmailInDb(true);
    await redis.set(preferenceCacheKey(SELLER), '{"overrides":[{"category":"games"}]}');

    expect((await cache().load(pg.sql, SELLER)).overrides).toEqual([
      { ...tradingEmail, enabled: true },
    ]);
  });

  it('still works when Redis is down', async () => {
    const offline = createRedisClient({ url: 'redis://127.0.0.1:1' }); // never connected
    const warn = vi.spyOn(log, 'warn');
    const prefs = createPreferenceCache({ redis: () => offline, log });
    await setTradingEmailInDb(true);

    try {
      expect((await prefs.load(pg.sql, SELLER)).overrides).toEqual([
        { ...tradingEmail, enabled: true },
      ]);
      await expect(prefs.clear(SELLER)).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        { userId: SELLER },
        expect.stringContaining('expire within 10 minutes'),
      );
    } finally {
      offline.destroy();
    }
  });

  it('keeps users apart', async () => {
    const prefs = cache();
    await setTradingEmailInDb(true);
    await prefs.load(pg.sql, SELLER);

    expect(await redis.keys('notification:prefs:*')).toEqual([preferenceCacheKey(SELLER)]);
  });
});
