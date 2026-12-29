import { type Client, Code, ConnectError, createClient } from '@connectrpc/connect';
import { createGrpcTransport } from '@connectrpc/connect-node';
import {
  Channel,
  NotificationService,
  type Preferences,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createPreferenceCache, preferenceCacheKey } from '../../src/features/preferences/cache.js';
import { createRedisClient, type RedisClient } from '../../src/infrastructure/redis/client.js';
import { USER_ID_HEADER } from '../../src/transport/grpc/caller.js';
import { createGrpcServer, type GrpcServer } from '../../src/transport/grpc/server.js';
import { testConfig, testUnsubscribeTokens } from '../fixtures/config.js';
import { BUYER, SELLER } from '../fixtures/events.js';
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
let server: GrpcServer;
let client: Client<typeof NotificationService>;

beforeAll(async () => {
  [pg, redisContainer] = await Promise.all([startPostgres(), startRedis()]);
  redis = createRedisClient({ url: redisContainer.url });
  await redis.connect();

  server = createGrpcServer({
    host: '127.0.0.1',
    port: 0,
    log,
    db: () => pg.sql,
    redis: () => redis,
    publisher: { publish: async () => undefined },
    unsubscribeTokens: testUnsubscribeTokens(),
    preferenceCache: createPreferenceCache({ redis: () => redis, log }),
  });
  await server.start();
  client = createClient(
    NotificationService,
    createGrpcTransport({ baseUrl: `http://127.0.0.1:${server.port()}` }),
  );
});

afterAll(async () => {
  await server?.stop();
  await redis?.close();
  await redisContainer?.container.stop();
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  await redis.flushAll();
  await pg.sql`TRUNCATE notification_preferences, notification_settings`;
});

const as = (userId: string) => ({ headers: { [USER_ID_HEADER]: userId } });

const cell = (prefs: Preferences | undefined, category: string, channel: Channel) =>
  prefs?.preferences.find((item) => item.category === category && item.channel === channel);

async function grpcCode(call: Promise<unknown>): Promise<Code | undefined> {
  try {
    await call;
    return undefined;
  } catch (error) {
    return ConnectError.from(error).code;
  }
}

const tradingEmailOn = { category: 'trading', channel: Channel.EMAIL, enabled: true };

describe('GetPreferences', () => {
  it('gives a new user every box with the defaults', async () => {
    const { preferences } = await client.getPreferences({}, as(SELLER));

    expect(preferences?.preferences).toHaveLength(15);
    expect(cell(preferences, 'trading', Channel.EMAIL)).toMatchObject({
      enabled: false,
      locked: false,
    });
    expect(cell(preferences, 'security', Channel.PUSH)).toMatchObject({
      enabled: true,
      locked: true,
    });
    expect(preferences).toMatchObject({
      locale: 'en',
      timeZone: 'Asia/Colombo',
      quietHoursFrom: '',
      quietHoursTo: '',
    });
  });

  it('needs the caller user id', async () => {
    expect(await grpcCode(client.getPreferences({}))).toBe(Code.Unauthenticated);
  });
});

describe('UpdatePreferences', () => {
  it('saves the change and returns the new grid', async () => {
    const { preferences } = await client.updatePreferences(
      {
        preferences: [tradingEmailOn],
        timeZone: 'asia/colombo',
        quietHoursFrom: '22:00',
        quietHoursTo: '07:00',
      },
      as(SELLER),
    );

    expect(cell(preferences, 'trading', Channel.EMAIL)).toMatchObject({ enabled: true });
    expect(preferences).toMatchObject({
      timeZone: 'Asia/Colombo',
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });

    const read = await client.getPreferences({}, as(SELLER));
    expect(read.preferences).toEqual(preferences);
  });

  it('clears the cached preferences', async () => {
    await redis.set(preferenceCacheKey(SELLER), JSON.stringify({ overrides: [] }));

    await client.updatePreferences({ preferences: [tradingEmailOn] }, as(SELLER));

    expect(await redis.exists(preferenceCacheKey(SELLER))).toBe(0);
  });

  it('ignores changes to security', async () => {
    const { preferences } = await client.updatePreferences(
      { preferences: [{ category: 'security', channel: Channel.EMAIL, enabled: false }] },
      as(SELLER),
    );

    expect(cell(preferences, 'security', Channel.EMAIL)).toMatchObject({
      enabled: true,
      locked: true,
    });
  });

  it('keeps settings that were not sent and clears quiet hours with empty values', async () => {
    await client.updatePreferences(
      { timeZone: 'Europe/London', quietHoursFrom: '22:00', quietHoursTo: '07:00' },
      as(SELLER),
    );

    const { preferences } = await client.updatePreferences(
      { quietHoursFrom: '', quietHoursTo: '' },
      as(SELLER),
    );

    expect(preferences).toMatchObject({
      timeZone: 'Europe/London',
      quietHoursFrom: '',
      quietHoursTo: '',
    });
  });

  it('changes only the calling user', async () => {
    await client.updatePreferences({ preferences: [tradingEmailOn] }, as(SELLER));

    const { preferences } = await client.getPreferences({}, as(BUYER));

    expect(cell(preferences, 'trading', Channel.EMAIL)).toMatchObject({ enabled: false });
  });

  it.each([
    [
      'an unspecified channel',
      { preferences: [{ ...tradingEmailOn, channel: Channel.UNSPECIFIED }] },
    ],
    ['an unknown category', { preferences: [{ ...tradingEmailOn, category: 'games' }] }],
    ['a made-up time zone', { timeZone: 'Mars/Base' }],
    ['half of the quiet hours', { quietHoursFrom: '22:00' }],
  ])('rejects %s', async (_name, request) => {
    expect(await grpcCode(client.updatePreferences(request, as(SELLER)))).toBe(
      Code.InvalidArgument,
    );
    expect(await pg.sql`SELECT 1 FROM notification_preferences`).toHaveLength(0);
  });

  it('needs the caller user id', async () => {
    expect(await grpcCode(client.updatePreferences({ preferences: [tradingEmailOn] }))).toBe(
      Code.Unauthenticated,
    );
  });
});
