import type { Channel } from '../features/preferences/defaults.js';
import {
  type InAppContent,
  isAllowedActionUrl,
  type NotificationTypeDefinition,
  type PushContent,
} from './define.js';
import { createFormatter, type FormatOptions } from './format.js';
import { orderCancelled } from './types/order-cancelled.js';
import { orderExpired } from './types/order-expired.js';
import { orderFilled } from './types/order-filled.js';
import { orderPartiallyFilled } from './types/order-partially-filled.js';
import { orderPlaced } from './types/order-placed.js';
import { tradeBought } from './types/trade-bought.js';
import { tradeSold } from './types/trade-sold.js';

const definitions: NotificationTypeDefinition[] = [
  tradeSold,
  tradeBought,
  orderPlaced,
  orderPartiallyFilled,
  orderFilled,
  orderCancelled,
  orderExpired,
];

export const notificationTypes: ReadonlyMap<string, NotificationTypeDefinition> = new Map(
  definitions.map((definition) => [definition.type, definition]),
);

export function getNotificationType(type: string): NotificationTypeDefinition {
  const definition = notificationTypes.get(type);

  if (!definition) {
    throw new Error(`Unknown notification type: ${type}`);
  }

  return definition;
}

export type RenderedContent = InAppContent | PushContent;

function checkUrl(type: string, url: string | undefined): void {
  if (url !== undefined && !isAllowedActionUrl(url)) {
    throw new Error(`${type}: action URL must be a relative path or gridx:// link, got "${url}"`);
  }
}

export function renderContent(
  definition: NotificationTypeDefinition,
  channel: Exclude<Channel, 'email'>,
  data: unknown,
  options: FormatOptions = {},
): RenderedContent {
  const parsed = definition.schema.parse(data);
  const format = createFormatter(options);

  if (channel === 'in_app') {
    const content = definition.inApp(parsed, format);
    checkUrl(definition.type, content.actionUrl);
    return content;
  }

  const content = definition.push(parsed, format);
  checkUrl(definition.type, content.url);
  return content;
}

export function renderNotification(
  type: string,
  channel: Exclude<Channel, 'email'>,
  data: unknown,
  options: FormatOptions = {},
): RenderedContent {
  return renderContent(getNotificationType(type), channel, data, options);
}
