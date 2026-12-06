import type { FastifyBaseLogger } from 'fastify';
import type postgres from 'postgres';

import { MAX_ATTEMPTS } from '../delivery/backoff.js';
import { deliveriesReapedTotal } from '../observability/metrics.js';

// A worker that crashed mid-send leaves its job in processing. Once locked_until has passed,
// the job goes back to the queue, or fails if it already used all its attempts.
export async function reapStuckJobs(sql: postgres.Sql): Promise<number> {
  const rows = await sql`
    UPDATE notification_deliveries
    SET status = CASE WHEN attempts >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'retrying' END::delivery_status,
        last_error_code = 'stuck',
        last_error = 'Worker did not finish before locked_until',
        locked_until = NULL,
        next_attempt_at = now()
    WHERE status = 'processing' AND locked_until < now()
    RETURNING id
  `;

  return rows.length;
}

export interface StuckJobsReaperOptions {
  db: () => postgres.Sql;
  log: FastifyBaseLogger;
  intervalMs?: number;
}

export function createStuckJobsReaper(options: StuckJobsReaperOptions) {
  const intervalMs = options.intervalMs ?? 30_000;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;

  async function tick() {
    try {
      const count = await reapStuckJobs(options.db());

      if (count > 0) {
        deliveriesReapedTotal.inc(count);
        options.log.warn({ count }, 'Re-queued delivery jobs stuck in processing');
      }
    } catch (error) {
      options.log.error({ err: error }, 'Stuck jobs reaper failed');
    }
  }

  return {
    start() {
      timer = setInterval(() => {
        running ??= tick().finally(() => (running = undefined));
      }, intervalMs);
    },

    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}
