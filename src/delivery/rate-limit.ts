import type { FastifyBaseLogger } from 'fastify';

import { type Category, MANDATORY_CATEGORIES } from '../features/preferences/defaults.js';
import type { RedisClient } from '../infrastructure/redis/client.js';

export type LimitedChannel = 'push' | 'email' | 'realtime';

interface Window {
  name: string;
  seconds: number;
  max: number;
}

export const USER_LIMITS: Readonly<Record<LimitedChannel, readonly Window[]>> = {
  push: [
    { name: 'minute', seconds: 60, max: 10 },
    { name: 'hour', seconds: 3_600, max: 60 },
  ],
  email: [
    { name: '10min', seconds: 600, max: 5 },
    { name: 'day', seconds: 86_400, max: 30 },
  ],
  realtime: [{ name: 'minute', seconds: 60, max: 30 }],
};

export type RateLimitResult = { allowed: true } | { allowed: false; window: string; resetAt: Date }; // window e.g. 'hour'

// Counts only when every window has room, so a blocked send does not use up the next window.
// Redis' own clock picks the window, so all workers count in the same one.
const CHECK_SCRIPT = `
local now = tonumber(redis.call('TIME')[1])
local keys = {}
local blocked, resetAt = nil, 0
for i = 1, #ARGV, 3 do
  local seconds = tonumber(ARGV[i + 1])
  local key = KEYS[1] .. ':' .. ARGV[i] .. ':' .. math.floor(now / seconds)
  if tonumber(redis.call('GET', key) or '0') >= tonumber(ARGV[i + 2]) then
    local windowEnd = now - (now % seconds) + seconds
    if windowEnd > resetAt then blocked, resetAt = ARGV[i], windowEnd end
  end
  keys[#keys + 1] = { key, seconds }
end
if blocked then return { blocked, resetAt } end
for _, item in ipairs(keys) do
  if redis.call('INCR', item[1]) == 1 then redis.call('EXPIRE', item[1], item[2]) end
end
return {}
`;

export const rateLimitKey = (channel: LimitedChannel, userId: string) =>
  `notification:rate:${channel}:${userId}`;

export interface UserRateLimiter {
  check(userId: string, channel: LimitedChannel, category: Category): Promise<RateLimitResult>;
}

export interface UserRateLimiterDeps {
  redis: () => RedisClient;
  log: FastifyBaseLogger;
}

export function createUserRateLimiter({ redis, log }: UserRateLimiterDeps): UserRateLimiter {
  return {
    async check(userId, channel, category) {
      if (MANDATORY_CATEGORIES.has(category)) return { allowed: true }; // security is never limited

      try {
        const client = redis();
        if (!client.isReady) throw new Error('Redis is not connected');

        const [blocked, resetAt] = (await client.eval(CHECK_SCRIPT, {
          keys: [rateLimitKey(channel, userId)],
          arguments: USER_LIMITS[channel].flatMap((w) => [
            w.name,
            String(w.seconds),
            String(w.max),
          ]),
        })) as [string?, number?];

        return blocked
          ? { allowed: false, window: blocked, resetAt: new Date(Number(resetAt) * 1_000) } // when the window ends
          : { allowed: true };
      } catch (error) {
        log.warn({ err: error, channel }, 'Rate limit check failed; sending anyway');
        return { allowed: true };
      }
    },
  };
}
