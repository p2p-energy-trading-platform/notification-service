import { Code, ConnectError, createClient, createRouterTransport } from '@connectrpc/connect';
import { NotificationService } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { decodeCursor, encodeCursor } from '../../src/features/inbox/cursor.js';
import { InvalidCursorError } from '../../src/features/inbox/errors.js';
import { createUnreadCounter, type UnreadCounter } from '../../src/features/inbox/unread-count.js';
import type { DbClient } from '../../src/infrastructure/database/client.js';
import type { RedisClient } from '../../src/infrastructure/redis/client.js';
import { USER_ID_HEADER } from '../../src/transport/grpc/caller.js';
import {
  createNotificationService,
  MAX_MARK_AS_READ_IDS,
  pageSize,
} from '../../src/transport/grpc/notification-service.js';
import { testConfig, testUnsubscribeTokens } from '../fixtures/config.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

const USER = '7f6c2a1e-3b4d-4c5e-8f9a-0b1c2d3e4f5a';
const ID = '11111111-2222-4333-8444-555555555555';

describe('inbox cursor', () => {
  it('round-trips the position of the last item', () => {
    const cursor = { occurredAt: '2026-12-07T08:30:00.123456Z', id: ID };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it.each([
    ['not base64 json', 'abc'],
    ['wrong shape', Buffer.from('{"a":1}').toString('base64url')],
    ['bad id', Buffer.from('["2026-12-07T08:30:00Z","x"]').toString('base64url')],
    ['bad time', Buffer.from(`["yesterday","${ID}"]`).toString('base64url')],
  ])('rejects a cursor with %s', (_name, value) => {
    expect(() => decodeCursor(value)).toThrow(InvalidCursorError);
  });
});

describe('pageSize', () => {
  it.each([
    [0, 20],
    [5, 5],
    [50, 50],
    [500, 50],
  ])('limit %i -> %i', (limit, size) => {
    expect(pageSize(limit)).toBe(size);
  });
});

function noDatabase(): DbClient {
  throw new Error('database should not be used');
}

async function codeOf(call: Promise<unknown>) {
  return ConnectError.from(
    await call.then(
      () => undefined,
      (error: unknown) => error,
    ),
  ).code;
}

describe('notification service request checks', () => {
  const unreadCounter: UnreadCounter = { get: async () => 0, refresh: async () => 0 };

  const client = createClient(
    NotificationService,
    createRouterTransport((router) =>
      router.service(
        NotificationService,
        createNotificationService({
          db: noDatabase,
          unreadCounter,
          publisher: { publish: async () => undefined },
          unsubscribeTokens: testUnsubscribeTokens(),
          log,
        }),
      ),
    ),
  );

  const asUser = { headers: { [USER_ID_HEADER]: USER } };

  it('rejects a call without the gateway user id', async () => {
    expect(await codeOf(client.getUnreadCount({}))).toBe(Code.Unauthenticated);
    expect(
      await codeOf(client.getUnreadCount({}, { headers: { [USER_ID_HEADER]: 'alice' } })),
    ).toBe(Code.Unauthenticated);
  });

  it('rejects more than 100 ids', async () => {
    const ids = Array.from({ length: MAX_MARK_AS_READ_IDS + 1 }, () => crypto.randomUUID());
    expect(await codeOf(client.markAsRead({ notificationIds: ids }, asUser))).toBe(
      Code.InvalidArgument,
    );
  });

  it('rejects ids that are not UUIDs', async () => {
    expect(await codeOf(client.markAsRead({ notificationIds: ['1'] }, asUser))).toBe(
      Code.InvalidArgument,
    );
    expect(await codeOf(client.archiveNotification({ notificationId: '1' }, asUser))).toBe(
      Code.InvalidArgument,
    );
  });

  it('requires up_to for mark all as read', async () => {
    expect(await codeOf(client.markAllAsRead({}, asUser))).toBe(Code.InvalidArgument);
  });
});

type RedisGet = (key: string) => Promise<string | null>;
type RedisSet = (...args: unknown[]) => Promise<string>;

interface FakeRedisOptions {
  isReady?: boolean;
  get?: RedisGet;
  set?: RedisSet;
}

function fakeRedis(options: FakeRedisOptions = {}) {
  return {
    isReady: options.isReady ?? true,
    get: vi.fn<RedisGet>(options.get ?? (async () => null)),
    set: vi.fn<RedisSet>(options.set ?? (async () => 'OK')),
  };
}

async function redisDown(): Promise<never> {
  throw new Error('ECONNRESET');
}

function counterWith(redis: ReturnType<typeof fakeRedis>, unread = 3) {
  const db = vi.fn<() => DbClient>(() => (async () => [{ count: unread }]) as unknown as DbClient);
  const counter = createUnreadCounter({
    db,
    redis: () => redis as unknown as RedisClient,
    log,
  });
  return { counter, db };
}

describe('unread counter', () => {
  it('returns the cached count without PostgreSQL', async () => {
    const { counter, db } = counterWith(fakeRedis({ get: async () => '7' }));

    expect(await counter.get(USER)).toBe(7);
    expect(db).not.toHaveBeenCalled();
  });

  it('rebuilds the count from PostgreSQL on a miss and caches it', async () => {
    const redis = fakeRedis();
    const { counter } = counterWith(redis, 3);

    expect(await counter.get(USER)).toBe(3);
    expect(redis.set).toHaveBeenCalledWith(`notification:unread:${USER}`, '3', {
      expiration: { type: 'EX', value: 300 },
    });
  });

  it('uses PostgreSQL when Redis is not connected', async () => {
    const redis = fakeRedis({ isReady: false });
    const { counter } = counterWith(redis, 4);

    expect(await counter.get(USER)).toBe(4);
    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('uses PostgreSQL when a Redis command fails', async () => {
    const { counter } = counterWith(fakeRedis({ get: redisDown, set: redisDown }), 5);

    expect(await counter.get(USER)).toBe(5);
  });

  it('ignores a cached value that is not a count', async () => {
    const { counter } = counterWith(fakeRedis({ get: async () => 'oops' }), 2);

    expect(await counter.get(USER)).toBe(2);
  });
});
