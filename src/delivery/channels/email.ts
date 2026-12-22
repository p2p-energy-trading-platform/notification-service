import type { DbClient } from '../../infrastructure/database/client.js';
import type { AuthClient } from '../../infrastructure/auth-client/client.js';
import type { EmailProvider } from '../../infrastructure/email/provider.js';
import { loadRecipientSettings } from '../../features/notifications/recipient.js';
import { type Category, isChannelEnabled } from '../../features/preferences/defaults.js';
import { isEmailSuppressed } from '../../features/suppressions/suppressions.js';
import { renderEmail, type RenderedEmail } from '../../templates/email/render.js';
import { emailSkipReason } from '../email-policy.js';
import { DeliveryError } from '../errors.js';
import type { ChannelSender, DeliveryJob } from '../types.js';

export interface EmailSenderDeps {
  db: () => DbClient;
  auth: Pick<AuthClient, 'getUser'>;
  provider: EmailProvider;
  webAppUrl: string;
  companyAddress: string;
}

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

export function createEmailSender(deps: EmailSenderDeps): ChannelSender {
  async function render(
    notification: StoredNotification,
    settings: { locale?: string; timeZone?: string },
  ): Promise<RenderedEmail> {
    try {
      return await renderEmail(notification.type, notification.data, {
        webAppUrl: deps.webAppUrl,
        companyAddress: deps.companyAddress,
        locale: settings.locale,
        timeZone: settings.timeZone,
      });
    } catch (error) {
      throw new DeliveryError(
        `Could not render ${notification.type}: ${(error as Error).message}`,
        {
          permanent: true,
          code: 'render_failed',
        },
      );
    }
  }

  return {
    channel: 'email',

    async send(job) {
      const sql = deps.db();
      const notification = await loadNotification(sql, job);
      const settings = await loadRecipientSettings(sql, job.userId);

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

      const email = await render(notification, settings);

      const { messageId } = await deps.provider.send({
        to: user.name ? { email: user.email, name: user.name } : { email: user.email },
        ...email,
        headers: { 'X-GridX-Delivery-Id': job.id },
      });

      return messageId === undefined ? {} : { providerMessageId: messageId };
    },
  };
}
