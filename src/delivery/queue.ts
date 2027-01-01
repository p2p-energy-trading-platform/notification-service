import type postgres from 'postgres';

import type { Channel } from '../features/preferences/defaults.js';
import type { DeliveryJob } from './types.js';

const MAX_ERROR_LENGTH = 1_000;

export interface DeliveryQueue {
  claim(channel: Channel, limit: number, lockSeconds: number): Promise<DeliveryJob[]>;
  markSent(job: DeliveryJob, providerMessageId: string | undefined): Promise<void>;
  markSkipped(job: DeliveryJob, reason: string): Promise<void>;
  markDelayed(job: DeliveryJob, until: Date): Promise<void>;
  markRetry(job: DeliveryJob, delayMs: number, code: string, error: string): Promise<void>;
  markFailed(job: DeliveryJob, code: string, error: string): Promise<void>;
}

// Every update matches the claimed attempt, so a job the reaper gave to another worker is
// never overwritten by the worker that lost it.
export function createDeliveryQueue(sql: () => postgres.Sql): DeliveryQueue {
  return {
    async claim(channel, limit, lockSeconds) {
      return sql()<DeliveryJob[]>`
        UPDATE notification_deliveries d
        SET status = 'processing',
            locked_until = now() + make_interval(secs => ${lockSeconds}),
            attempts = d.attempts + 1
        WHERE d.id IN (
          SELECT id
          FROM notification_deliveries
          WHERE channel = ${channel}::delivery_channel
            AND status IN ('pending', 'retrying')
            AND next_attempt_at <= now()
          ORDER BY priority DESC, next_attempt_at
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING d.id, d.notification_id AS "notificationId", d.user_id AS "userId",
                  d.channel, d.priority, d.attempts
      `;
    },

    async markSent(job, providerMessageId) {
      await sql()`
        UPDATE notification_deliveries
        SET status = 'sent', sent_at = now(), locked_until = NULL,
            provider_message_id = ${providerMessageId ?? null}
        WHERE id = ${job.id} AND status = 'processing' AND attempts = ${job.attempts}
      `;
    },

    async markSkipped(job, reason) {
      await sql()`
        UPDATE notification_deliveries
        SET status = 'skipped', skip_reason = ${reason}, locked_until = NULL
        WHERE id = ${job.id} AND status = 'processing' AND attempts = ${job.attempts}
      `;
    },

    async markDelayed(job, until) {
      await sql()`
        UPDATE notification_deliveries
        SET status = 'pending', locked_until = NULL, next_attempt_at = ${until},
            attempts = attempts - 1
        WHERE id = ${job.id} AND status = 'processing' AND attempts = ${job.attempts}
      `;
    },

    async markRetry(job, delayMs, code, error) {
      await sql()`
        UPDATE notification_deliveries
        SET status = 'retrying', locked_until = NULL,
            next_attempt_at = now() + make_interval(secs => ${delayMs / 1_000}),
            last_error_code = ${code}, last_error = ${error.slice(0, MAX_ERROR_LENGTH)}
        WHERE id = ${job.id} AND status = 'processing' AND attempts = ${job.attempts}
      `;
    },

    async markFailed(job, code, error) {
      await sql()`
        UPDATE notification_deliveries
        SET status = 'failed', locked_until = NULL,
            last_error_code = ${code}, last_error = ${error.slice(0, MAX_ERROR_LENGTH)}
        WHERE id = ${job.id} AND status = 'processing' AND attempts = ${job.attempts}
      `;
    },
  };
}
