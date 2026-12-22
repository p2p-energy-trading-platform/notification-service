import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt';
import { type Client, Code, ConnectError, createClient } from '@connectrpc/connect';
import { createGrpcTransport } from '@connectrpc/connect-node';
import { NotificationService } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { unreadCountKey } from '../../src/features/inbox/unread-count.js';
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

async function startServer(redisClient: RedisClient): Promise<GrpcServer> {
  const grpc = createGrpcServer({
    host: '127.0.0.1',
    port: 0,
    log,
    db: () => pg.sql,
    redis: () => redisClient,
    publisher: { publish: async () => undefined },
    unsubscribeTokens: testUnsubscribeTokens(),
  });
  await grpc.start();
  return grpc;
}

function clientFor(grpc: GrpcServer) {
  return createClient(
    NotificationService,
    createGrpcTransport({ baseUrl: `http://127.0.0.1:${grpc.port()}` }),
  );
}

beforeAll(async () => {
  [pg, redisContainer] = await Promise.all([startPostgres(), startRedis()]);
  redis = createRedisClient({ url: redisContainer.url });
  await redis.connect();
  server = await startServer(redis);
  client = clientFor(server);
});

afterAll(async () => {
  await server?.stop();
  await redis?.close();
  await pg?.sql.end();
  await Promise.all([pg?.container.stop(), redisContainer?.container.stop()]);
});

afterEach(async () => {
  await pg.sql`TRUNCATE notifications CASCADE`;
  await redis.flushAll();
});

const as = (userId: string) => ({ headers: { [USER_ID_HEADER]: userId } });

interface Seed {
  userId?: string;
  category?: string;
  occurredAt?: string; // offset from now, e.g. "-5 minutes"
  read?: boolean;
  archived?: boolean;
}

async function seed(item: Seed = {}): Promise<string> {
  const [row] = await pg.sql<{ id: string }[]>`
    INSERT INTO notifications (
      user_id, type, category, title, body, data, action_url,
      source_event_id, dedupe_key, occurred_at, read_at, archived_at
    ) VALUES (
      ${item.userId ?? BUYER}, 'trade.bought', ${item.category ?? 'trading'}, 'Energy bought',
      'You bought 4 kWh', ${pg.sql.json({ tradeId: 't-1' })}, '/trades/t-1',
      'evt', gen_random_uuid()::text, now() + ${item.occurredAt ?? '0 seconds'}::interval,
      ${item.read ? pg.sql`now()` : null}, ${item.archived ? pg.sql`now()` : null}
    )
    RETURNING id
  `;

  return row!.id;
}

// Newest first: item 0 is the newest.
async function seedMany(count: number, item: Seed = {}): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    ids.push(await seed({ ...item, occurredAt: `-${index} seconds` }));
  }
  return ids;
}

async function codeOf(call: Promise<unknown>): Promise<Code | undefined> {
  return call.then(
    () => undefined,
    (error: unknown) => ConnectError.from(error).code,
  );
}

async function rowState(id: string) {
  const [row] = await pg.sql<{ readAt: Date | null; archivedAt: Date | null }[]>`
    SELECT read_at AS "readAt", archived_at AS "archivedAt" FROM notifications WHERE id = ${id}
  `;
  return row;
}

describe('ListNotifications', () => {
  it('returns the newest first with every field', async () => {
    const older = await seed({ occurredAt: '-1 hour' });
    const newer = await seed({ read: true });

    const { notifications, nextCursor } = await client.listNotifications({}, as(BUYER));

    expect(notifications.map((n) => n.id)).toEqual([newer, older]);
    expect(nextCursor).toBe('');
    expect(notifications[1]).toMatchObject({
      type: 'trade.bought',
      category: 'trading',
      title: 'Energy bought',
      body: 'You bought 4 kWh',
      actionUrl: '/trades/t-1',
      data: { tradeId: 't-1' },
    });
    expect(notifications[1]!.readAt).toBeUndefined();
    expect(notifications[0]!.readAt).toBeDefined();
    expect(timestampDate(notifications[1]!.occurredAt!).getTime()).toBeLessThan(Date.now());
  });

  it('pages with a cursor, 20 by default, without skipping or repeating', async () => {
    const ids = await seedMany(45);

    const first = await client.listNotifications({}, as(BUYER));
    const second = await client.listNotifications({ cursor: first.nextCursor }, as(BUYER));
    const third = await client.listNotifications({ cursor: second.nextCursor }, as(BUYER));

    expect(first.notifications).toHaveLength(20);
    expect(third.nextCursor).toBe('');
    expect([first, second, third].flatMap((page) => page.notifications.map((n) => n.id))).toEqual(
      ids,
    );
  });

  it('keeps the order for items with the same occurred_at', async () => {
    await pg.sql`
      INSERT INTO notifications (user_id, type, category, title, body, source_event_id, dedupe_key, occurred_at)
      SELECT ${BUYER}, 'trade.bought', 'trading', 't', 'b', 'evt', gen_random_uuid()::text,
             '2026-12-07 08:30:00.123456+00'
      FROM generate_series(1, 5)
    `;

    const seen: string[] = [];
    let cursor = '';
    do {
      const page = await client.listNotifications({ limit: 2, cursor }, as(BUYER));
      seen.push(...page.notifications.map((n) => n.id));
      cursor = page.nextCursor;
    } while (cursor);

    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });

  it('allows at most 50 per page', async () => {
    await seedMany(55);

    const page = await client.listNotifications({ limit: 500 }, as(BUYER));

    expect(page.notifications).toHaveLength(50);
    expect(page.nextCursor).not.toBe('');
  });

  it('filters by unread and category, and hides archived items', async () => {
    const unreadTrading = await seed();
    await seed({ read: true });
    const unreadDevice = await seed({ category: 'device', occurredAt: '-1 minute' });
    await seed({ archived: true });

    const unread = await client.listNotifications({ unreadOnly: true }, as(BUYER));
    const device = await client.listNotifications({ category: 'device' }, as(BUYER));
    const all = await client.listNotifications({}, as(BUYER));

    expect(unread.notifications.map((n) => n.id)).toEqual([unreadTrading, unreadDevice]);
    expect(device.notifications.map((n) => n.id)).toEqual([unreadDevice]);
    expect(all.notifications).toHaveLength(3);
  });

  it("never returns another user's notifications", async () => {
    await seed({ userId: SELLER });

    expect((await client.listNotifications({}, as(BUYER))).notifications).toEqual([]);
  });

  it('rejects a bad cursor', async () => {
    expect(await codeOf(client.listNotifications({ cursor: 'nope' }, as(BUYER)))).toBe(
      Code.InvalidArgument,
    );
  });

  it('rejects a call without the gateway user id', async () => {
    expect(await codeOf(client.listNotifications({}))).toBe(Code.Unauthenticated);
  });
});

describe('GetUnreadCount', () => {
  it('rebuilds the count from PostgreSQL on a miss and caches it in Redis', async () => {
    await seedMany(3);
    await seed({ read: true });
    await seed({ archived: true });

    expect((await client.getUnreadCount({}, as(BUYER))).count).toBe(3);
    expect(await redis.get(unreadCountKey(BUYER))).toBe('3');
    expect(await redis.ttl(unreadCountKey(BUYER))).toBeGreaterThan(0);
  });

  it('reads the count from Redis when it is cached', async () => {
    await redis.set(unreadCountKey(BUYER), '42');

    expect((await client.getUnreadCount({}, as(BUYER))).count).toBe(42);
  });

  it('uses PostgreSQL when Redis is down', async () => {
    await seedMany(2);
    const offline = createRedisClient({ url: 'redis://127.0.0.1:1' }); // never connected
    const fallback = await startServer(offline);

    try {
      expect((await clientFor(fallback).getUnreadCount({}, as(BUYER))).count).toBe(2);
    } finally {
      await fallback.stop();
      offline.destroy();
    }
  });
});

describe('MarkAsRead', () => {
  it('marks items read, returns the new unread count and is idempotent', async () => {
    const [a, b, c] = await seedMany(3);

    const first = await client.markAsRead({ notificationIds: [a!, b!] }, as(BUYER));
    const readAt = (await rowState(a!))!.readAt;
    const again = await client.markAsRead({ notificationIds: [a!, b!, a!] }, as(BUYER));

    expect(first.unreadCount).toBe(1);
    expect(again.unreadCount).toBe(1);
    expect((await rowState(a!))!.readAt).toEqual(readAt);
    expect((await rowState(c!))!.readAt).toBeNull();
    expect(await redis.get(unreadCountKey(BUYER))).toBe('1');
  });

  it("returns NOT_FOUND for another user's notification and changes nothing", async () => {
    const mine = await seed();
    const theirs = await seed({ userId: SELLER });

    expect(await codeOf(client.markAsRead({ notificationIds: [mine, theirs] }, as(BUYER)))).toBe(
      Code.NotFound,
    );
    expect((await rowState(mine))!.readAt).toBeNull();
    expect((await rowState(theirs))!.readAt).toBeNull();
  });
});

describe('MarkAllAsRead', () => {
  it('only marks items up to upTo', async () => {
    const old = await seed({ occurredAt: '-10 minutes' });
    const recent = await seed({ occurredAt: '-1 second' });
    await seed({ userId: SELLER, occurredAt: '-10 minutes' });

    const upTo = timestampFromDate(new Date(Date.now() - 5 * 60_000));
    const { unreadCount } = await client.markAllAsRead({ upTo }, as(BUYER));

    expect(unreadCount).toBe(1);
    expect((await rowState(old))!.readAt).not.toBeNull();
    expect((await rowState(recent))!.readAt).toBeNull();
    expect((await client.getUnreadCount({}, as(SELLER))).count).toBe(1);
  });
});

describe('ArchiveNotification', () => {
  it('hides the item without deleting it and updates the unread count', async () => {
    const [keep, archive] = await seedMany(2);
    expect((await client.getUnreadCount({}, as(BUYER))).count).toBe(2);

    await client.archiveNotification({ notificationId: archive! }, as(BUYER));
    await client.archiveNotification({ notificationId: archive! }, as(BUYER));

    const { notifications } = await client.listNotifications({}, as(BUYER));
    expect(notifications.map((n) => n.id)).toEqual([keep]);
    expect((await rowState(archive!))!.archivedAt).not.toBeNull();
    expect((await client.getUnreadCount({}, as(BUYER))).count).toBe(1);
  });

  it("returns NOT_FOUND for another user's notification", async () => {
    const theirs = await seed({ userId: SELLER });

    expect(await codeOf(client.archiveNotification({ notificationId: theirs }, as(BUYER)))).toBe(
      Code.NotFound,
    );
    expect((await rowState(theirs))!.archivedAt).toBeNull();
  });
});
