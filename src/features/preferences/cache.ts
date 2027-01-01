import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';

import type { RedisClient } from '../../infrastructure/redis/client.js';
import {
  loadRecipientSettings,
  type RecipientSettings,
  type SettingsLoader,
} from '../notifications/recipient.js';
import { CATEGORIES, CHANNELS } from './defaults.js';

const TTL_SECONDS = 600; // safety net: a missed clear is fixed within 10 minutes

export const preferenceCacheKey = (userId: string) => `notification:prefs:${userId}`;

const cachedSettings = z.object({
  overrides: z.array(
    z.object({ category: z.enum(CATEGORIES), channel: z.enum(CHANNELS), enabled: z.boolean() }),
  ),
  locale: z.string().optional(),
  timeZone: z.string().optional(),
  quietHoursFrom: z.string().optional(),
  quietHoursTo: z.string().optional(),
});

export interface PreferenceCache {
  load: SettingsLoader;
  clear(userId: string): Promise<void>;
}

export interface PreferenceCacheDeps {
  redis: () => RedisClient;
  log: FastifyBaseLogger;
}

export function createPreferenceCache({ redis, log }: PreferenceCacheDeps): PreferenceCache {
  function readyClient(): RedisClient | undefined {
    try {
      const client = redis();
      return client.isReady ? client : undefined;
    } catch {
      return undefined;
    }
  }

  async function read(userId: string): Promise<RecipientSettings | undefined> {
    const client = readyClient();
    if (!client) return undefined;

    try {
      const raw = await client.get(preferenceCacheKey(userId));
      const parsed = raw === null ? undefined : cachedSettings.safeParse(JSON.parse(raw));
      return parsed?.success ? (parsed.data as RecipientSettings) : undefined;
    } catch (error) {
      log.warn({ err: error }, 'Could not read preferences from Redis');
      return undefined;
    }
  }

  async function write(userId: string, settings: RecipientSettings): Promise<void> {
    const client = readyClient();
    if (!client) return;

    try {
      await client.set(preferenceCacheKey(userId), JSON.stringify(settings), {
        expiration: { type: 'EX', value: TTL_SECONDS },
      });
    } catch (error) {
      log.warn({ err: error }, 'Could not write preferences to Redis');
    }
  }

  return {
    async load(sql, userId) {
      const cached = await read(userId);
      if (cached) return cached;

      const settings = await loadRecipientSettings(sql, userId);
      await write(userId, settings);
      return settings;
    },

    async clear(userId) {
      const client = readyClient();
      if (!client) {
        log.warn({ userId }, 'Redis is down; cached preferences expire within 10 minutes');
        return;
      }

      try {
        await client.del(preferenceCacheKey(userId));
      } catch (error) {
        log.warn({ err: error, userId }, 'Could not clear cached preferences');
      }
    },
  };
}
