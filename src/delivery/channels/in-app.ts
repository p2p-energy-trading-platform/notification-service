import { getNotification } from '../../features/inbox/inbox.js';
import type { UnreadCounter } from '../../features/inbox/unread-count.js';
import type { DbClient } from '../../infrastructure/database/client.js';
import type { Category } from '../../features/preferences/defaults.js';
import { notificationCreated, unreadCountChanged } from '../../realtime/events.js';
import type { RealtimePublisher } from '../../realtime/publisher.js';
import { DeliveryError } from '../errors.js';
import type { UserRateLimiter } from '../rate-limit.js';
import type { ChannelSender } from '../types.js';

export interface InAppSenderDeps {
  db: () => DbClient;
  unreadCounter: UnreadCounter;
  publisher: RealtimePublisher;
  rateLimiter?: Pick<UserRateLimiter, 'check'>;
}

export function createInAppSender({
  db,
  unreadCounter,
  publisher,
  rateLimiter,
}: InAppSenderDeps): ChannelSender {
  // Over the limit the app gets only the new badge number; the item waits in the inbox.
  async function overLimit(userId: string, category: string): Promise<boolean> {
    if (!rateLimiter) return false;
    const limit = await rateLimiter.check(userId, 'realtime', category as Category);
    return !limit.allowed;
  }

  return {
    channel: 'in_app',

    async send(job) {
      const notification = await getNotification(db(), job.userId, job.notificationId);

      if (!notification) {
        throw new DeliveryError('Notification is archived or deleted', {
          permanent: true,
          code: 'notification_gone',
        });
      }

      const unreadCount = await unreadCounter.refresh(job.userId);
      const countOnly = job.attempts === 1 && (await overLimit(job.userId, notification.category)); // a Kafka retry was already counted
      const event = countOnly
        ? unreadCountChanged(job.id, job.userId, unreadCount)
        : notificationCreated(job.id, job.userId, notification, unreadCount);

      try {
        await publisher.publish(event);
      } catch (error) {
        throw new DeliveryError(`Could not publish to Kafka: ${(error as Error).message}`, {
          permanent: false,
          code: 'kafka_unavailable',
          cause: error,
        });
      }

      return {};
    },
  };
}
