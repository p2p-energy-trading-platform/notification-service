import { timestampDate } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError, type ServiceImpl } from '@connectrpc/connect';
import {
  NotificationService,
  Platform,
  type RealtimeUserEvent,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';

import type { DbClient } from '../../infrastructure/database/client.js';
import {
  type Platform as DevicePlatform,
  registerPushToken,
  unregisterPushToken,
} from '../../features/devices/push-tokens.js';
import { decodeCursor, encodeCursor } from '../../features/inbox/cursor.js';
import {
  archiveNotification,
  listNotifications,
  markAllAsRead,
  markAsRead,
} from '../../features/inbox/inbox.js';
import { toProto } from '../../features/inbox/proto.js';
import type { UnreadCounter } from '../../features/inbox/unread-count.js';
import type { UnsubscribeTokens } from '../../features/unsubscribe/token.js';
import type { PreferenceCache } from '../../features/preferences/cache.js';
import { getPreferences, updatePreferences } from '../../features/preferences/preferences.js';
import * as preferencesProto from '../../features/preferences/proto.js';
import { unsubscribeByToken } from '../../features/unsubscribe/unsubscribe.js';
import { notificationAllRead, notificationRead } from '../../realtime/events.js';
import type { RealtimePublisher } from '../../realtime/publisher.js';
import { callerUserId } from './caller.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;
export const MAX_MARK_AS_READ_IDS = 100;

export interface NotificationServiceDeps {
  db: () => DbClient;
  unreadCounter: UnreadCounter;
  publisher: RealtimePublisher;
  unsubscribeTokens: UnsubscribeTokens;
  preferenceCache?: PreferenceCache;
  log: FastifyBaseLogger;
}

const uuidSchema = z.uuid();

export function pageSize(limit: number): number {
  return limit === 0 ? DEFAULT_PAGE_SIZE : Math.min(limit, MAX_PAGE_SIZE);
}

function invalidArgument(message: string): ConnectError {
  return new ConnectError(message, Code.InvalidArgument);
}

const PLATFORMS: Partial<Record<Platform, DevicePlatform>> = {
  [Platform.IOS]: 'ios',
  [Platform.ANDROID]: 'android',
};

function devicePlatform(platform: Platform): DevicePlatform {
  const value = PLATFORMS[platform];

  if (!value) {
    throw invalidArgument('platform must be IOS or ANDROID');
  }

  return value;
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

// Inbox and device RPCs. user_id always comes from the gateway, never from the request.
export function createNotificationService(
  deps: NotificationServiceDeps,
): Partial<ServiceImpl<typeof NotificationService>> {
  const { db, unreadCounter, publisher, unsubscribeTokens, preferenceCache, log } = deps;

  // Not awaited: the items are already read, so a Kafka problem must not slow or fail the call.
  function publish(event: RealtimeUserEvent): void {
    publisher
      .publish(event)
      .catch((error: unknown) =>
        log.error({ err: error, type: event.type }, 'Could not publish realtime event'),
      );
  }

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

      const changed = await markAsRead(db(), userId, ids);
      const unreadCount = await unreadCounter.refresh(userId);

      if (changed.length > 0) {
        publish(notificationRead(userId, changed, unreadCount));
      }

      return { unreadCount };
    },

    async markAllAsRead(request, context) {
      const userId = callerUserId(context);

      if (!request.upTo) {
        throw invalidArgument('up_to is required');
      }

      const changed = await markAllAsRead(db(), userId, timestampDate(request.upTo));
      const unreadCount = await unreadCounter.refresh(userId);

      if (changed > 0) {
        publish(notificationAllRead(userId, unreadCount));
      }

      return { unreadCount };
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

    async registerPushToken(request, context) {
      const userId = callerUserId(context);

      await registerPushToken(db(), userId, {
        installationId: request.installationId,
        expoToken: request.expoToken,
        platform: devicePlatform(request.platform),
        appVersion: request.appVersion,
        deviceName: request.deviceName,
      });

      return {};
    },

    async unregisterPushToken(request, context) {
      const userId = callerUserId(context);

      if (!request.installationId.trim()) {
        throw invalidArgument('installation_id is required');
      }

      await unregisterPushToken(db(), userId, request.installationId.trim());

      return {};
    },

    async getPreferences(_request, context) {
      const userId = callerUserId(context);
      const grid = await getPreferences(db(), userId);

      return { preferences: preferencesProto.toProto(grid) };
    },

    async updatePreferences(request, context) {
      const userId = callerUserId(context);
      const grid = await updatePreferences(
        db(),
        userId,
        preferencesProto.fromProto(request),
        preferenceCache,
      );

      return { preferences: preferencesProto.toProto(grid) };
    },

    async unsubscribeByToken(request) {
      return {
        category: await unsubscribeByToken(db(), unsubscribeTokens, request.token, preferenceCache),
      };
    },
  };
}
