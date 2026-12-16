import { getNotification } from '../../features/inbox/inbox.js';
import type { UnreadCounter } from '../../features/inbox/unread-count.js';
import type { DbClient } from '../../infrastructure/database/client.js';
import { notificationCreated } from '../../realtime/events.js';
import type { RealtimePublisher } from '../../realtime/publisher.js';
import { DeliveryError } from '../errors.js';
import type { ChannelSender } from '../types.js';

export interface InAppSenderDeps {
  db: () => DbClient;
  unreadCounter: UnreadCounter;
  publisher: RealtimePublisher;
}

export function createInAppSender({
  db,
  unreadCounter,
  publisher,
}: InAppSenderDeps): ChannelSender {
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

      try {
        await publisher.publish(notificationCreated(job.id, job.userId, notification, unreadCount));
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
