import { describe, expect, it } from 'vitest';

import { isAllowedActionUrl } from '../../src/templates/define.js';
import {
  notificationTypes,
  renderContent,
  renderNotification,
} from '../../src/templates/registry.js';

const samples: Record<string, unknown> = {
  'trade.sold': {
    tradeId: '101',
    sellOrderId: '7',
    quantityWh: 5_000,
    priceMicroAedPerKwh: 250_000,
  },
  'trade.bought': {
    tradeId: '101',
    buyOrderId: '8',
    quantityWh: 5_000,
    priceMicroAedPerKwh: 250_000,
  },
  'order.placed': {
    orderId: '7',
    side: 'sell',
    quantityWh: 10_000,
    priceMicroAedPerKwh: 250_000,
  },
  'order.partially_filled': { orderId: '7', originalWh: 10_000, remainingWh: 6_000 },
  'order.filled': { orderId: '7', originalWh: 10_000 },
  'order.cancelled': { orderId: '7', originalWh: 10_000, remainingWh: 4_000 },
  'order.expired': { orderId: '7', originalWh: 10_000, remainingWh: 2_500 },
};

const expected: Record<string, { inApp: object; push: object }> = {
  'trade.sold': {
    inApp: {
      title: 'Energy sold',
      body: 'You sold 5 kWh at AED 0.25/kWh.',
      actionUrl: '/trades/101',
    },
    push: { title: 'Energy sold', body: '5 kWh sold at AED 0.25/kWh', url: 'gridx://trades/101' },
  },
  'trade.bought': {
    inApp: {
      title: 'Energy bought',
      body: 'You bought 5 kWh at AED 0.25/kWh.',
      actionUrl: '/trades/101',
    },
    push: {
      title: 'Energy bought',
      body: '5 kWh bought at AED 0.25/kWh',
      url: 'gridx://trades/101',
    },
  },
  'order.placed': {
    inApp: {
      title: 'Sell order placed',
      body: 'Your order to sell 10 kWh at AED 0.25/kWh is live.',
      actionUrl: '/orders/7',
    },
    push: {
      title: 'Sell order placed',
      body: '10 kWh at AED 0.25/kWh',
      url: 'gridx://orders/7',
    },
  },
  'order.partially_filled': {
    inApp: {
      title: 'Order partially filled',
      body: '40% filled: 4 kWh of 10 kWh. 6 kWh still open.',
      actionUrl: '/orders/7',
    },
    push: {
      title: 'Order partially filled',
      body: '40% filled (4 kWh of 10 kWh)',
      url: 'gridx://orders/7',
    },
  },
  'order.filled': {
    inApp: {
      title: 'Order filled',
      body: 'Your order for 10 kWh is fully filled.',
      actionUrl: '/orders/7',
    },
    push: { title: 'Order filled', body: '10 kWh fully filled', url: 'gridx://orders/7' },
  },
  'order.cancelled': {
    inApp: {
      title: 'Order cancelled',
      body: 'Your order was cancelled. 4 kWh of 10 kWh was not filled.',
      actionUrl: '/orders/7',
    },
    push: { title: 'Order cancelled', body: '4 kWh not filled', url: 'gridx://orders/7' },
  },
  'order.expired': {
    inApp: {
      title: 'Order expired',
      body: 'Your order expired. 2.5 kWh of 10 kWh was not filled.',
      actionUrl: '/orders/7',
    },
    push: { title: 'Order expired', body: '2.5 kWh not filled', url: 'gridx://orders/7' },
  },
};

const TYPES = [
  'trade.sold',
  'trade.bought',
  'order.placed',
  'order.partially_filled',
  'order.filled',
  'order.cancelled',
  'order.expired',
];

describe('notification types', () => {
  it('defines exactly the planned types', () => {
    expect([...notificationTypes.keys()].toSorted()).toEqual(TYPES.toSorted());
  });

  it.each(TYPES)('%s has a category, priority, schema and push options', (type) => {
    const definition = notificationTypes.get(type)!;

    expect(definition.category).toBe('trading');
    expect(definition.priority).toBeGreaterThan(0);
    expect(definition.schema.safeParse(samples[type]).success).toBe(true);
    expect(definition.pushOptions.ttlSeconds).toBeGreaterThan(0);
    expect(definition.pushOptions.groupKey?.(samples[type] as never)).toMatch(/^order:\d+$/);
  });

  it.each(TYPES)('%s renders in-app content', (type) => {
    expect(renderNotification(type, 'in_app', samples[type])).toEqual(expected[type]!.inApp);
  });

  it.each(TYPES)('%s renders push content', (type) => {
    expect(renderNotification(type, 'push', samples[type])).toEqual(expected[type]!.push);
  });

  it.each(TYPES)('%s rejects data that does not match its schema', (type) => {
    expect(() => renderNotification(type, 'in_app', {})).toThrow(/expected/i);
  });

  it('rejects an unknown type', () => {
    expect(() => renderNotification('trade.unknown', 'in_app', {})).toThrow(/Unknown/);
  });

  it('rejects negative quantities', () => {
    expect(() =>
      renderNotification('order.filled', 'in_app', { orderId: '7', originalWh: -1 }),
    ).toThrow(/>=0|too small/i);
  });

  it('formats for the user locale', () => {
    const content = renderNotification('trade.sold', 'in_app', samples['trade.sold'], {
      locale: 'de-DE',
    });

    expect(content.body).toBe('You sold 5 kWh at 0,25 AED/kWh.');
  });

  it.each([
    ['in_app', { inApp: () => ({ title: 't', body: 'b', actionUrl: 'https://evil.example' }) }],
    ['push', { push: () => ({ title: 't', body: 'b', url: '//evil.example' }) }],
  ] as const)('refuses to render an unsafe %s URL', (channel, override) => {
    const unsafe = { ...notificationTypes.get('order.filled')!, ...override };

    expect(() => renderContent(unsafe, channel, samples['order.filled'])).toThrow(/gridx:\/\//);
  });
});

describe('isAllowedActionUrl', () => {
  it.each(['/trades/1', '/orders/7?tab=fills', 'gridx://trades/1'])('allows %s', (url) => {
    expect(isAllowedActionUrl(url)).toBe(true);
  });

  it.each([
    'https://evil.example',
    'http://localhost/x',
    '//evil.example/path',
    'javascript:alert(1)',
    '/\\evil.example',
    'gridx://',
    'trades/1',
    '',
  ])('rejects %s', (url) => {
    expect(isAllowedActionUrl(url)).toBe(false);
  });
});
