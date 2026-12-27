import { createHash } from 'node:crypto';

import type { PushMessage } from '../../infrastructure/push/provider.js';
import type { PushContent } from '../../templates/define.js';
import type { FormatOptions } from '../../templates/format.js';
import { getNotificationType, renderContent } from '../../templates/registry.js';
import { DeliveryError } from '../errors.js';

export const HIGH_PRIORITY_FROM = 40; // trades (50) and order results (40) wake the phone; order.placed (10) can wait
const MAX_COLLAPSE_ID_LENGTH = 64; // Apple's limit

export interface PushNotification {
  type: string; 
  data: Record<string, unknown>;
}

export function pushPriority(priority: number): PushMessage['priority'] {
  return priority >= HIGH_PRIORITY_FROM ? 'high' : 'normal';
}

export function collapseId(groupKey: string): string {
  if (groupKey.length <= MAX_COLLAPSE_ID_LENGTH) {
    return groupKey;
  }

  return createHash('sha256').update(groupKey).digest('hex').slice(0, 32);
}

function render(notification: PushNotification, settings: FormatOptions) {
  try {
    const definition = getNotificationType(notification.type);
    const content = renderContent(definition, 'push', notification.data, settings) as PushContent;
    const groupKey = definition.pushOptions.groupKey?.(definition.schema.parse(notification.data));

    return { definition, content, groupKey };
  } catch (error) {
    throw new DeliveryError(`Could not render ${notification.type}: ${(error as Error).message}`, {
      permanent: true,
      code: 'render_failed',
    });
  }
}

// One message per phone. The text is the same on every phone, only `to` changes.
export function buildPushMessages(
  notification: PushNotification,
  expoTokens: readonly string[],
  settings: FormatOptions = {},
): PushMessage[] {
  const { definition, content, groupKey } = render(notification, settings);

  const message: Omit<PushMessage, 'to'> = {
    title: content.title,
    body: content.body,
    data: content.url === undefined ? {} : { url: content.url },
    channelId: definition.pushOptions.channelId,
    ttl: definition.pushOptions.ttlSeconds,
    priority: pushPriority(definition.priority),
    ...(groupKey !== undefined && { collapseId: collapseId(groupKey) }),
  };

  return expoTokens.map((to) => ({ to, ...message }));
}
