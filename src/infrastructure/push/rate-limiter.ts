import type { RedisClient } from '../redis/client.js';

const KEY_PREFIX = 'push:rate';

// One counter per second for all workers. Redis' own clock picks the second, so worker clocks don't matter.
// Returns 0 when the messages may go now, otherwise how many ms to wait for the next second.
const ACQUIRE_SCRIPT = `
local now = redis.call('TIME')
local key = KEYS[1] .. ':' .. now[1]
local wanted = tonumber(ARGV[1])
local count = redis.call('INCRBY', key, wanted)
if count == wanted then redis.call('PEXPIRE', key, 2000) end
if count > tonumber(ARGV[2]) then
  redis.call('DECRBY', key, wanted)
  return 1000 - math.floor(tonumber(now[2]) / 1000)
end
return 0
`;

export interface PushRateLimiter {
  acquire(count: number): Promise<void>; 
}

export interface PushRateLimiterOptions {
  redis: () => RedisClient;
  maxPerSecond: number; // e.g. 500
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createPushRateLimiter(options: PushRateLimiterOptions): PushRateLimiter {
  const { redis, maxPerSecond, sleep = defaultSleep } = options;

  return {
    async acquire(count) {
      if (count > maxPerSecond) {
        throw new RangeError(`cannot send ${count} pushes at once, the limit is ${maxPerSecond}/s`);
      }

      for (;;) {
        const waitMs = Number(
          await redis().eval(ACQUIRE_SCRIPT, {
            keys: [KEY_PREFIX],
            arguments: [String(count), String(maxPerSecond)],
          }),
        );

        if (waitMs <= 0) return;
        await sleep(waitMs);
      }
    },
  };
}
