import type { FastifyBaseLogger } from 'fastify';

import type { DbClient } from '../../infrastructure/database/client.js';
import type { RedisClient } from '../../infrastructure/redis/client.js';
import { countUnread } from './inbox.js';

const TTL_SECONDS = 300;

export const unreadCountKey = (userId: string) => `notification:unread:${userId}`;

export interface UnreadCounter {
  get(userId: string): Promise<number>;
  refresh(userId: string): Promise<number>; // recount from PostgreSQL and cache it
}

export interface UnreadCounterDeps {
  db: () => DbClient;
  redis: () => RedisClient;
  log: FastifyBaseLogger;
}

export function createUnreadCounter({ db, redis, log }: UnreadCounterDeps): UnreadCounter {
  async function readCache(userId: string): Promise<number | undefined> {
    const client = redis();

    if (!client.isReady) {
      return undefined;
    }

    try {
      const cached = Number((await client.get(unreadCountKey(userId))) ?? Number.NaN);
      return Number.isInteger(cached) && cached >= 0 ? cached : undefined;
    } catch (error) {
      log.warn({ err: error }, 'Could not read unread count from Redis');
      return undefined;
    }
  }

  async function writeCache(userId: string, count: number): Promise<void> {
    const client = redis();

    if (!client.isReady) {
      return;
    }

    try {
      await client.set(unreadCountKey(userId), String(count), {
        expiration: { type: 'EX', value: TTL_SECONDS },
      });
    } catch (error) {
      log.warn({ err: error }, 'Could not write unread count to Redis');
    }
  }

  async function refresh(userId: string): Promise<number> {
    const count = await countUnread(db(), userId);
    await writeCache(userId, count);
    return count;
  }

  return {
    async get(userId) {
      return (await readCache(userId)) ?? refresh(userId);
    },
    refresh,
  };
}
