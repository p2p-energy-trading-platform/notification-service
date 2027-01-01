import { randomUUID } from 'node:crypto';

import { create } from '@bufbuild/protobuf';
import { timestampNow } from '@bufbuild/protobuf/wkt';
import {
  type RealtimeUserEvent,
  RealtimeUserEventSchema,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';

import type { InboxNotification } from '../features/inbox/inbox.js';
import { toProto } from '../features/inbox/proto.js';

const SCHEMA_VERSION = 1;

// eventId is the delivery job id, so a retry repeats the same id and clients can drop it.
export function notificationCreated(
  eventId: string,
  userId: string,
  notification: InboxNotification,
  unreadCount: number,
): RealtimeUserEvent {
  return create(RealtimeUserEventSchema, {
    eventId,
    schemaVersion: SCHEMA_VERSION,
    type: 'notification.created',
    userId,
    occurredAt: timestampNow(),
    notification: toProto(notification),
    unreadCount,
  });
}

export function notificationRead(
  userId: string,
  notificationIds: string[],
  unreadCount: number,
): RealtimeUserEvent {
  return create(RealtimeUserEventSchema, {
    eventId: randomUUID(),
    schemaVersion: SCHEMA_VERSION,
    type: 'notification.read',
    userId,
    occurredAt: timestampNow(),
    unreadCount,
    notificationIds,
  });
}

export function unreadCountChanged(
  eventId: string,
  userId: string,
  unreadCount: number,
): RealtimeUserEvent {
  return create(RealtimeUserEventSchema, {
    eventId,
    schemaVersion: SCHEMA_VERSION,
    type: 'notification.unread_count',
    userId,
    occurredAt: timestampNow(),
    unreadCount,
  });
}

export function notificationAllRead(userId: string, unreadCount: number): RealtimeUserEvent {
  return create(RealtimeUserEventSchema, {
    eventId: randomUUID(),
    schemaVersion: SCHEMA_VERSION,
    type: 'notification.all_read',
    userId,
    occurredAt: timestampNow(),
    unreadCount,
  });
}
