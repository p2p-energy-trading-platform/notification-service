import type { JsonObject, MessageInitShape } from '@bufbuild/protobuf';
import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError, type ServiceImpl } from '@connectrpc/connect';
import {
  type NotificationSchema,
  NotificationService,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import { z } from 'zod';

import type { DbClient } from '../../infrastructure/database/client.js';
import { decodeCursor, encodeCursor } from '../../features/inbox/cursor.js';
import {
  archiveNotification,
  type InboxNotification,
  listNotifications,
  markAllAsRead,
  markAsRead,
} from '../../features/inbox/inbox.js';
import type { UnreadCounter } from '../../features/inbox/unread-count.js';
import { callerUserId } from './caller.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;
export const MAX_MARK_AS_READ_IDS = 100;

export interface NotificationServiceDeps {
  db: () => DbClient;
  unreadCounter: UnreadCounter;
}

const uuidSchema = z.uuid();

export function pageSize(limit: number): number {
  return limit === 0 ? DEFAULT_PAGE_SIZE : Math.min(limit, MAX_PAGE_SIZE);
}

function invalidArgument(message: string): ConnectError {
  return new ConnectError(message, Code.InvalidArgument);
}

function notificationIds(ids: string[]): string[] {
  if (ids.length > MAX_MARK_AS_READ_IDS) {
    throw invalidArgument(`at most ${MAX_MARK_AS_READ_IDS} notification_ids are allowed`);
  }

  if (!ids.every((id) => uuidSchema.safeParse(id).success)) {
    throw invalidArgument('notification_ids must be UUIDs');
  }

  return [...new Set(ids)];
}

function toProto(notification: InboxNotification): MessageInitShape<typeof NotificationSchema> {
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

// Inbox RPCs. user_id always comes from the gateway, never from the request.
export function createNotificationService(
  deps: NotificationServiceDeps,
): Partial<ServiceImpl<typeof NotificationService>> {
  const { db, unreadCounter } = deps;

  return {
    async listNotifications(request, context) {
      const userId = callerUserId(context);

      const page = await listNotifications(db(), userId, {
        limit: pageSize(request.limit),
        cursor: request.cursor ? decodeCursor(request.cursor) : undefined,
        unreadOnly: request.unreadOnly,
        category: request.category || undefined,
      });

      return {
        notifications: page.notifications.map(toProto),
        nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : '',
      };
    },

    async getUnreadCount(_request, context) {
      return { count: await unreadCounter.get(callerUserId(context)) };
    },

    async markAsRead(request, context) {
      const userId = callerUserId(context);
      const ids = notificationIds(request.notificationIds);

      await markAsRead(db(), userId, ids);

      return { unreadCount: await unreadCounter.refresh(userId) };
    },

    async markAllAsRead(request, context) {
      const userId = callerUserId(context);

      if (!request.upTo) {
        throw invalidArgument('up_to is required');
      }

      await markAllAsRead(db(), userId, timestampDate(request.upTo));

      return { unreadCount: await unreadCounter.refresh(userId) };
    },

    async archiveNotification(request, context) {
      const userId = callerUserId(context);

      if (!uuidSchema.safeParse(request.notificationId).success) {
        throw invalidArgument('notification_id must be a UUID');
      }

      await archiveNotification(db(), userId, request.notificationId);
      await unreadCounter.refresh(userId); // an archived item no longer counts as unread

      return {};
    },
  };
}
