import { describe, expect, it } from 'vitest';

import {
  CATEGORIES,
  CHANNELS,
  type Category,
  type Channel,
  DEFAULT_CHANNELS,
  enabledChannels,
  isChannelEnabled,
  type PreferenceOverride,
} from '../../src/features/preferences/defaults.js';
import { notificationTypes } from '../../src/templates/registry.js';

const allChannels = (category: Category) => ({ category, channels: CHANNELS });

const matrix: Record<Category, Record<Channel, boolean>> = {
  security: { in_app: true, push: true, email: true },
  trading: { in_app: true, push: true, email: false },
  device_alerts: { in_app: true, push: true, email: true },
  market_alerts: { in_app: true, push: false, email: false },
  product_news: { in_app: false, push: false, email: false },
};

function off(category: Category, channel: Channel): PreferenceOverride {
  return { category, channel, enabled: false };
}

function on(category: Category, channel: Channel): PreferenceOverride {
  return { category, channel, enabled: true };
}

function type(name: string) {
  return notificationTypes.get(name)!;
}

describe('default channel matrix', () => {
  it('matches the plan', () => {
    expect(DEFAULT_CHANNELS).toEqual(matrix);
  });

  const cells = CATEGORIES.flatMap((category) =>
    CHANNELS.map((channel) => [category, channel, matrix[category][channel]] as const),
  );

  it.each(cells)('%s / %s is %s by default', (category, channel, enabled) => {
    expect(isChannelEnabled(allChannels(category), channel)).toBe(enabled);
  });
});

describe('user overrides', () => {
  it('turns a default-on channel off', () => {
    expect(isChannelEnabled(allChannels('trading'), 'push', [off('trading', 'push')])).toBe(false);
  });

  it('turns a default-off channel on', () => {
    expect(isChannelEnabled(allChannels('trading'), 'email', [on('trading', 'email')])).toBe(true);
  });

  it('only applies to its own category and channel', () => {
    const overrides = [off('device_alerts', 'push'), off('trading', 'email')];

    expect(isChannelEnabled(allChannels('trading'), 'push', overrides)).toBe(true);
  });

  it('cannot turn off a mandatory (security) channel', () => {
    const overrides = CHANNELS.map((channel) => off('security', channel));

    expect(enabledChannels(allChannels('security'), overrides)).toEqual(CHANNELS);
  });

  it('lets product_news be opted in', () => {
    expect(enabledChannels(allChannels('product_news'), [on('product_news', 'in_app')])).toEqual([
      'in_app',
    ]);
  });
});

describe('per-type exceptions', () => {
  const everythingOn = CHANNELS.map((channel) => ({
    category: 'trading' as const,
    channel,
    enabled: true,
  }));

  it('order.placed is in-app only, even with every trading channel on', () => {
    expect(enabledChannels(type('order.placed'), everythingOn)).toEqual(['in_app']);
  });

  it('order.partially_filled never sends email, even with trading email on', () => {
    expect(enabledChannels(type('order.partially_filled'), everythingOn)).toEqual([
      'in_app',
      'push',
    ]);
  });

  it('other trading types send email when the user turns it on', () => {
    expect(enabledChannels(type('order.filled'), everythingOn)).toEqual([
      'in_app',
      'push',
      'email',
    ]);
  });

  it.each(['trade.sold', 'trade.bought', 'order.filled', 'order.cancelled', 'order.expired'])(
    '%s uses the trading defaults (in-app + push)',
    (name) => {
      expect(enabledChannels(type(name))).toEqual(['in_app', 'push']);
    },
  );

  it('a mandatory type still respects its allowed channels', () => {
    expect(enabledChannels({ category: 'security', channels: ['email'] })).toEqual(['email']);
  });
});
