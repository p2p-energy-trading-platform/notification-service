export const CHANNELS = ['in_app', 'push', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];

export const CATEGORIES = [
  'security',
  'trading',
  'device_alerts',
  'market_alerts',
  'product_news',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const MANDATORY_CATEGORIES: ReadonlySet<Category> = new Set(['security']);

export const DEFAULT_CHANNELS: Readonly<Record<Category, Readonly<Record<Channel, boolean>>>> = {
  security: { in_app: true, push: true, email: true },
  trading: { in_app: true, push: true, email: false },
  device_alerts: { in_app: true, push: true, email: true },
  market_alerts: { in_app: true, push: false, email: false },
  product_news: { in_app: false, push: false, email: false },
};

export interface PreferenceOverride {
  category: Category;
  channel: Channel;
  enabled: boolean;
}

export interface PreferenceTarget {
  category: Category;
  channels: readonly Channel[];
}

// enabled = (mandatory OR (override ?? default)) AND channel allowed for the type
export function isChannelEnabled(
  type: PreferenceTarget,
  channel: Channel,
  overrides: readonly PreferenceOverride[] = [],
): boolean {
  if (!type.channels.includes(channel)) {
    return false;
  }

  if (MANDATORY_CATEGORIES.has(type.category)) {
    return true;
  }

  const override = overrides.find(
    (item) => item.category === type.category && item.channel === channel,
  );

  return override ? override.enabled : DEFAULT_CHANNELS[type.category][channel];
}

export function enabledChannels(
  type: PreferenceTarget,
  overrides: readonly PreferenceOverride[] = [],
): Channel[] {
  return CHANNELS.filter((channel) => isChannelEnabled(type, channel, overrides));
}
