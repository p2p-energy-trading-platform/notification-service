import type { JsonObject, MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import type { NotificationSchema } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';

import type { InboxNotification } from './inbox.js';

export function toProto(
  notification: InboxNotification,
): MessageInitShape<typeof NotificationSchema> {
  return {
    id: notification.id,
    type: notification.type,
    category: notification.category,
    title: notification.title,
    body: notification.body,
    actionUrl: notification.actionUrl ?? '',
    data: notification.data as JsonObject,
    occurredAt: timestampFromDate(notification.occurredAt),
    readAt: notification.readAt ? timestampFromDate(notification.readAt) : undefined,
  };
}
