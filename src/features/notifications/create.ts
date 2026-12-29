import type postgres from 'postgres';
import { z } from 'zod';

import type { InAppContent } from '../../templates/define.js';
import { getNotificationType, renderContent } from '../../templates/registry.js';
import { enabledChannels } from '../preferences/defaults.js';
import { dedupeKey, type NotificationIntent } from './intents.js';
import { loadRecipientSettings, type SettingsLoader } from './recipient.js';

type Tx = postgres.TransactionSql;

export const DELIVERY_NOTIFY_CHANNEL = 'notification_deliveries';

export type SkipReason = 'preference_off' | 'superseded';

const TERMINAL_ORDER_TYPES = ['order.filled', 'order.cancelled', 'order.expired'];

const ORDER_PROGRESS_TYPES = new Set(['order.placed', 'order.partially_filled']);

const userIdSchema = z.uuid();

async function hasTerminalNotification(tx: Tx, userId: string, groupKey: string): Promise<boolean> {
  const rows = await tx`
    SELECT 1
    FROM notifications
    WHERE user_id = ${userId}
      AND group_key = ${groupKey}
      AND type IN ${tx(TERMINAL_ORDER_TYPES)}
    LIMIT 1
  `;

  return rows.length > 0;
}

export interface CreateResult {
  notificationId?: string;
  pendingDeliveries: number;
}

export async function createNotification(
  tx: Tx,
  intent: NotificationIntent,
  loadSettings: SettingsLoader = loadRecipientSettings,
): Promise<CreateResult> {
  const definition = getNotificationType(intent.type);
  const userId = userIdSchema.parse(intent.userId);
  const data = definition.schema.parse(intent.data) as Record<string, unknown>;

  const settings = await loadSettings(tx, userId);
  const content = renderContent(definition, 'in_app', data, settings) as InAppContent;
  const groupKey = definition.pushOptions.groupKey?.(data) ?? null;
  const enabled = new Set(enabledChannels(definition, settings.overrides));

  const superseded =
    groupKey !== null &&
    ORDER_PROGRESS_TYPES.has(definition.type) &&
    (await hasTerminalNotification(tx, userId, groupKey));

  const [notification] = await tx<{ id: string }[]>`
    INSERT INTO notifications (
      user_id, type, category, title, body, data, action_url, group_key,
      source_event_id, dedupe_key, occurred_at, read_at
    ) VALUES (
      ${userId}, ${definition.type}, ${definition.category}, ${content.title}, ${content.body},
      ${tx.json(data as postgres.JSONValue)}, ${content.actionUrl ?? null}, ${groupKey},
      ${intent.sourceEventId}, ${dedupeKey(intent)}, ${intent.occurredAt},
      ${enabled.has('in_app') ? null : new Date()}
    )
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING id
  `;

  if (!notification) {
    return { pendingDeliveries: 0 };
  }

  let pendingDeliveries = 0;

  for (const channel of definition.channels) {
    let skipReason: SkipReason | null = null;

    if (!enabled.has(channel)) {
      skipReason = 'preference_off';
    } else if (superseded && channel !== 'in_app') {
      skipReason = 'superseded';
    }

    if (!skipReason) {
      pendingDeliveries += 1;
    }

    await tx`
      INSERT INTO notification_deliveries
        (notification_id, user_id, channel, status, priority, skip_reason)
      VALUES (
        ${notification.id}, ${userId}, ${channel}::delivery_channel,
        ${skipReason ? 'skipped' : 'pending'}::delivery_status, ${definition.priority}, ${skipReason}
      )
    `;
  }

  return { notificationId: notification.id, pendingDeliveries };
}

export async function createNotifications(
  tx: Tx,
  intents: readonly NotificationIntent[],
  loadSettings?: SettingsLoader,
): Promise<CreateResult[]> {
  const results: CreateResult[] = [];

  for (const intent of intents) {
    results.push(await createNotification(tx, intent, loadSettings));
  }

  if (results.some((result) => result.pendingDeliveries > 0)) {
    await tx`SELECT pg_notify(${DELIVERY_NOTIFY_CHANNEL}, '')`;
  }

  return results;
}
