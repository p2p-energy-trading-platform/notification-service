import type { z } from 'zod';

import type { Category, Channel } from '../features/preferences/defaults.js';
import type { Formatter } from './format.js';

export interface InAppContent {
  title: string;
  body: string;
  actionUrl?: string;
}

export interface PushContent {
  title: string;
  body: string;
  url?: string;
}

export interface EmailContent {
  subject: string;
  heading: string;
  body: string;
  details: { label: string; value: string }[];
  button: { label: string; path: string }; // a page of the web app, "/history/trades"
}

export interface PushOptions<Data> {
  ttlSeconds: number;
  channelId: string;
  groupKey?: (data: Data) => string;
}

export interface NotificationTypeDefinition<Schema extends z.ZodType = z.ZodType> {
  type: string;
  category: Category;
  priority: number;
  channels: readonly Channel[];
  schema: Schema;
  inApp: (data: z.infer<Schema>, format: Formatter) => InAppContent;
  push: (data: z.infer<Schema>, format: Formatter) => PushContent;
  pushOptions: PushOptions<z.infer<Schema>>;
  email: (data: z.infer<Schema>, format: Formatter) => EmailContent;
}

export function defineNotificationType<Schema extends z.ZodType>(
  definition: NotificationTypeDefinition<Schema>,
): NotificationTypeDefinition<Schema> {
  return definition;
}

export function isAllowedWebPath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\');
}

export function isAllowedActionUrl(url: string): boolean {
  if (url.startsWith('gridx://')) {
    return url.length > 'gridx://'.length;
  }

  return isAllowedWebPath(url);
}
