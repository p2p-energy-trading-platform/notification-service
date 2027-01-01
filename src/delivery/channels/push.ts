import type { FastifyBaseLogger } from 'fastify';

import {
  loadRecipientSettings,
  type SettingsLoader,
} from '../../features/notifications/recipient.js';
import {
  type Category,
  isChannelEnabled,
  MANDATORY_CATEGORIES,
} from '../../features/preferences/defaults.js';
import type { DbClient } from '../../infrastructure/database/client.js';
import type { PushProvider, PushTicket } from '../../infrastructure/push/provider.js';
import { notificationTypes } from '../../templates/registry.js';
import { DeliveryError } from '../errors.js';
import { quietHoursEnd } from '../quiet-hours.js';
import type { UserRateLimiter } from '../rate-limit.js';
import type { ChannelSender, DeliveryJob } from '../types.js';
import { buildPushMessages } from './push-message.js';

export const RECEIPT_DELAY_MINUTES = 15; // Expo has the receipt about 15 minutes after the ticket

// Our Apple or Google setup in Expo is wrong. Retrying won't help; a person has to fix it.
export const SETUP_ERRORS: ReadonlySet<string> = new Set([
  'InvalidCredentials',
  'MismatchSenderId',
]);

export interface PushSenderDeps {
  db: () => DbClient;
  loadSettings?: SettingsLoader;
  provider: PushProvider;
  rateLimiter?: Pick<UserRateLimiter, 'check'>;
  log: FastifyBaseLogger;
  now?: () => Date; // for tests
}

interface StoredNotification {
  type: string;
  category: Category;
  data: Record<string, unknown>;
  occurredAt: Date;
}

interface ActiveToken {
  id: string;
  expoToken: string;
}

async function loadNotification(sql: DbClient, job: DeliveryJob): Promise<StoredNotification> {
  const [notification] = await sql<StoredNotification[]>`
    SELECT type, category, data, occurred_at AS "occurredAt"
    FROM notifications
    WHERE id = ${job.notificationId} AND user_id = ${job.userId}
  `;

  if (!notification) {
    throw new DeliveryError('Notification was deleted', {
      permanent: true,
      code: 'notification_gone',
    });
  }

  return notification;
}

async function loadActiveTokens(sql: DbClient, userId: string): Promise<ActiveToken[]> {
  return sql<ActiveToken[]>`
    SELECT id, expo_token AS "expoToken"
    FROM push_tokens
    WHERE user_id = ${userId} AND is_active
    ORDER BY last_seen_at DESC
  `;
}

// The error when no phone accepted the push. undefined = at least one did.
function noTicketOkError(tickets: PushTicket[]): DeliveryError | undefined {
  const errors = tickets.flatMap((ticket) => (ticket.status === 'error' ? [ticket] : []));

  if (errors.length < tickets.length) {
    return undefined;
  }

  const first = errors[0];
  const names = new Set(errors.map((ticket) => ticket.error));

  if (names.has('MessageRateExceeded')) {
    return new DeliveryError('Too many pushes to this phone', {
      permanent: false,
      code: 'push_rate_limited',
    });
  }

  if (names.size === 1 && names.has('DeviceNotRegistered')) {
    return new DeliveryError('No phone accepts pushes anymore', {
      permanent: true,
      code: 'push_no_valid_device',
    });
  }

  if ([...names].some((name) => name !== undefined && SETUP_ERRORS.has(name))) {
    return new DeliveryError(first?.message ?? 'Push credentials are wrong', {
      permanent: true,
      code: 'push_invalid_credentials',
    });
  }

  return new DeliveryError(first?.message ?? 'Expo rejected the push', {
    permanent: true,
    code: 'push_rejected', // e.g. MessageTooBig
  });
}

export function createPushSender(deps: PushSenderDeps): ChannelSender {
  const now = deps.now ?? (() => new Date());

  // Saves ok tickets for the receipt job and turns off phones Expo says are gone.
  async function recordTickets(
    job: DeliveryJob,
    tokens: ActiveToken[],
    tickets: PushTicket[],
  ): Promise<void> {
    await deps.db().begin(async (tx) => {
      for (const [index, ticket] of tickets.entries()) {
        const token = tokens[index]!;

        if (ticket.status === 'ok') {
          await tx`
            INSERT INTO push_receipts_pending (ticket_id, delivery_id, push_token_id, check_after)
            VALUES (
              ${ticket.id}, ${job.id}, ${token.id},
              now() + make_interval(mins => ${RECEIPT_DELAY_MINUTES})
            )
            ON CONFLICT (ticket_id) DO NOTHING
          `;
        } else if (ticket.error === 'DeviceNotRegistered') {
          await tx`
            UPDATE push_tokens
            SET is_active = false, deactivated_at = now()
            WHERE id = ${token.id} AND is_active
          `;
        }
      }
    });
  }

  function logTicketErrors(job: DeliveryJob, tickets: PushTicket[]): void {
    for (const ticket of tickets) {
      if (ticket.status === 'ok') continue;

      if (ticket.error !== undefined && SETUP_ERRORS.has(ticket.error)) {
        deps.log.error(
          { jobId: job.id, error: ticket.error, message: ticket.message },
          'Push credentials are wrong; fix the Apple or Google setup in Expo',
        );
      } else {
        deps.log.warn(
          { jobId: job.id, error: ticket.error, message: ticket.message },
          'Expo rejected a push',
        );
      }
    }
  }

  return {
    channel: 'push',

    async send(job) {
      const sql = deps.db();
      const notification = await loadNotification(sql, job);
      const settings = await (deps.loadSettings ?? loadRecipientSettings)(sql, job.userId);

      const target = { category: notification.category, channels: ['push'] as const };
      if (!isChannelEnabled(target, 'push', settings.overrides)) {
        return { skipReason: 'preference_off' };
      }

      // A push about something from hours ago is noise; it is still in the inbox.
      const ttlSeconds = notificationTypes.get(notification.type)?.pushOptions.ttlSeconds;
      const ageSeconds = (now().getTime() - notification.occurredAt.getTime()) / 1_000;
      const remainingSeconds = Math.floor((ttlSeconds ?? Infinity) - ageSeconds);

      if (remainingSeconds < 1) {
        return { skipReason: 'push_expired' };
      }

      const tokens = await loadActiveTokens(sql, job.userId);
      if (tokens.length === 0) {
        return { skipReason: 'no_push_token' };
      }

      if (!MANDATORY_CATEGORIES.has(notification.category)) {
        const end = quietHoursEnd(now(), settings);
        if (end) {
          const waitSeconds = (end.getTime() - now().getTime()) / 1_000;
          return waitSeconds >= remainingSeconds
            ? { skipReason: 'quiet_hours' }
            : { delayUntil: end }; // old by morning: skip
        }
      }

      if (job.attempts === 1 && deps.rateLimiter) {
        const limit = await deps.rateLimiter.check(job.userId, 'push', notification.category);
        if (!limit.allowed) return { skipReason: 'rate_limited' };
      }

      const messages = buildPushMessages(
        notification,
        tokens.map((token) => token.expoToken),
        settings,
      ).map((message) => ({ ...message, ttl: Math.min(message.ttl, remainingSeconds) }));

      const tickets = await deps.provider.send(messages);

      await recordTickets(job, tokens, tickets);
      logTicketErrors(job, tickets);

      const error = noTicketOkError(tickets);
      if (error) {
        throw error;
      }

      const firstOk = tickets.find((ticket) => ticket.status === 'ok');

      return firstOk?.status === 'ok' ? { providerMessageId: firstOk.id } : {};
    },
  };
}
