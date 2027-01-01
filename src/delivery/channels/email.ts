import type { DbClient } from '../../infrastructure/database/client.js';
import type { AuthClient } from '../../infrastructure/auth-client/client.js';
import type { EmailProvider } from '../../infrastructure/email/provider.js';
import {
  loadRecipientSettings,
  type SettingsLoader,
} from '../../features/notifications/recipient.js';
import {
  type Category,
  isChannelEnabled,
  MANDATORY_CATEGORIES,
} from '../../features/preferences/defaults.js';
import {
  findSummary,
  finishSummary,
  holdForSummary,
  type WaitingSummary,
} from '../../features/email-summary/summary.js';
import { isEmailSuppressed } from '../../features/suppressions/suppressions.js';
import type { UnsubscribeTokens } from '../../features/unsubscribe/token.js';
import type { AuthUser } from '../../infrastructure/auth-client/client.js';
import {
  renderEmail,
  renderSummaryEmail,
  type RenderedEmail,
  type SummaryNotification,
} from '../../templates/email/render.js';
import { emailSkipReason } from '../email-policy.js';
import { DeliveryError } from '../errors.js';
import type { UserRateLimiter } from '../rate-limit.js';
import type { ChannelSender, DeliveryJob, SendResult } from '../types.js';

export interface EmailSenderDeps {
  db: () => DbClient;
  loadSettings?: SettingsLoader;
  auth: Pick<AuthClient, 'getUser'>;
  provider: EmailProvider;
  webAppUrl: string;
  companyAddress: string;
  unsubscribeTokens: UnsubscribeTokens;
  publicApiUrl: string;
  rateLimiter?: Pick<UserRateLimiter, 'check'>;
  now?: () => Date; // for tests
}

export const UNSUBSCRIBE_PATH = '/api/v1/notifications/unsubscribe';

interface StoredNotification {
  type: string;
  category: Category;
  data: Record<string, unknown>;
}

// Archived notifications are still emailed: the email is the user's record outside the app.
async function loadNotification(sql: DbClient, job: DeliveryJob): Promise<StoredNotification> {
  const [notification] = await sql<StoredNotification[]>`
    SELECT type, category, data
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

async function loadSummaryNotifications(
  sql: DbClient,
  userId: string,
  ids: string[],
): Promise<SummaryNotification[]> {
  return sql<SummaryNotification[]>`
    SELECT type, category, data
    FROM notifications
    WHERE user_id = ${userId} AND id = ANY(${ids}::uuid[])
    ORDER BY occurred_at
  `;
}

export function createEmailSender(deps: EmailSenderDeps): ChannelSender {
  const now = deps.now ?? (() => new Date());

  // Security emails cannot be turned off, so they get no link.
  function unsubscribeUrl(job: DeliveryJob, category: Category): string | undefined {
    if (MANDATORY_CATEGORIES.has(category)) {
      return undefined;
    }

    const url = new URL(UNSUBSCRIBE_PATH, deps.publicApiUrl);
    url.searchParams.set('token', deps.unsubscribeTokens.create({ userId: job.userId, category }));

    return url.href;
  }

  async function render(
    notifications: SummaryNotification[],
    settings: { locale?: string; timeZone?: string },
    unsubscribe: string | undefined,
  ): Promise<RenderedEmail> {
    const options = {
      webAppUrl: deps.webAppUrl,
      companyAddress: deps.companyAddress,
      locale: settings.locale,
      timeZone: settings.timeZone,
      unsubscribeUrl: unsubscribe,
    };
    const [first] = notifications;

    try {
      return notifications.length === 1 && first
        ? await renderEmail(first.type, first.data, options)
        : await renderSummaryEmail(notifications, options);
    } catch (error) {
      throw new DeliveryError(
        `Could not render ${notifications.map((n) => n.type).join(', ')}: ${(error as Error).message}`,
        {
          permanent: true,
          code: 'render_failed',
        },
      );
    }
  }

  async function deliver(
    job: DeliveryJob,
    user: AuthUser,
    email: RenderedEmail,
    unsubscribe: string | undefined,
  ): Promise<SendResult> {
    const { messageId } = await deps.provider.send({
      to: user.name ? { email: user.email, name: user.name } : { email: user.email },
      ...email,
      headers: {
        'X-GridX-Delivery-Id': job.id,
        ...(unsubscribe && {
          'List-Unsubscribe': `<${unsubscribe}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        }),
      },
    });

    return messageId === undefined ? {} : { providerMessageId: messageId };
  }

  async function sendSummary(job: DeliveryJob, summary: WaitingSummary): Promise<SendResult> {
    if (summary.sendAt > now()) {
      return { delayUntil: summary.sendAt }; // another item pushed the time later, e.g. the day is full
    }

    const sql = deps.db();
    const settings = await (deps.loadSettings ?? loadRecipientSettings)(sql, job.userId);
    const user = await deps.auth.getUser(job.userId);

    const all = await loadSummaryNotifications(sql, job.userId, summary.notificationIds);
    const items = all.filter(
      (n) =>
        isChannelEnabled(
          { category: n.category, channels: ['email'] },
          'email',
          settings.overrides,
        ) && emailSkipReason(user.status, n.category) === undefined,
    );

    if (items.length === 0 || (await isEmailSuppressed(sql, user.email))) {
      await finishSummary(sql, job.userId, job.id);
      return { skipReason: items.length === 0 ? 'preference_off' : 'email_suppressed' };
    }

    const categories = new Set(items.map((n) => n.category));
    const [only] = categories;
    const unsubscribe = categories.size === 1 && only ? unsubscribeUrl(job, only) : undefined;

    const result = await deliver(
      job,
      user,
      await render(items, settings, unsubscribe),
      unsubscribe,
    );
    await finishSummary(sql, job.userId, job.id);
    return result;
  }

  return {
    channel: 'email',

    async send(job) {
      const sql = deps.db();

      const summary = await findSummary(sql, job.userId, job.id);
      if (summary) return sendSummary(job, summary);

      const notification = await loadNotification(sql, job);
      const settings = await (deps.loadSettings ?? loadRecipientSettings)(sql, job.userId);

      const target = { category: notification.category, channels: ['email'] as const };
      if (!isChannelEnabled(target, 'email', settings.overrides)) {
        return { skipReason: 'preference_off' };
      }

      const user = await deps.auth.getUser(job.userId);

      const skipReason = emailSkipReason(user.status, notification.category);
      if (skipReason) {
        return { skipReason };
      }

      if (await isEmailSuppressed(sql, user.email)) {
        return { skipReason: 'email_suppressed' };
      }

      if (job.attempts === 1 && deps.rateLimiter) {
        const limit = await deps.rateLimiter.check(job.userId, 'email', notification.category);

        if (!limit.allowed) {
          const held = await holdForSummary(sql, {
            userId: job.userId,
            deliveryId: job.id,
            notificationId: job.notificationId,
            sendAt: limit.resetAt,
          });
          return held.sendsSummary ? { delayUntil: held.sendAt } : { skipReason: 'in_summary' };
        }
      }

      const unsubscribe = unsubscribeUrl(job, notification.category);
      const email = await render([notification], settings, unsubscribe);

      return deliver(job, user, email, unsubscribe);
    },
  };
}
