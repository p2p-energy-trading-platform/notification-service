import { describe, expect, it } from 'vitest';

import {
  buildPushMessages,
  collapseId,
  pushPriority,
} from '../../src/delivery/channels/push-message.js';
import { DeliveryError } from '../../src/delivery/errors.js';
import { notificationTypes } from '../../src/templates/registry.js';
import { samples } from '../fixtures/notification-samples.js';

const tradeSold = { type: 'trade.sold', data: samples['trade.sold'] as Record<string, unknown> };
const IPHONE = 'ExponentPushToken[iphone]';
const ANDROID = 'ExponentPushToken[android]';

describe('buildPushMessages', () => {
  it('builds one message per phone with the fields Expo needs', () => {
    const messages = buildPushMessages(tradeSold, [IPHONE, ANDROID]);

    expect(messages).toEqual([
      {
        to: IPHONE,
        title: 'Energy sold',
        body: expect.stringContaining('sold at'),
        data: { url: 'gridx://trades/101' },
        channelId: 'trading',
        ttl: 3600,
        priority: 'high',
        collapseId: 'order:7',
      },
      expect.objectContaining({ to: ANDROID, title: 'Energy sold' }),
    ]);
    expect(messages[0]?.body).toBe(messages[1]?.body);
  });

  it('builds nothing when the user has no phone', () => {
    expect(buildPushMessages(tradeSold, [])).toEqual([]);
  });

  it('uses the same grouping for every update of one order', () => {
    const ids = ['order.placed', 'order.partially_filled', 'order.filled'].map(
      (type) =>
        buildPushMessages({ type, data: samples[type] as Record<string, unknown> }, [IPHONE])[0]
          ?.collapseId,
    );

    expect(new Set(ids)).toEqual(new Set(['order:7']));
  });

  it.each([...notificationTypes.keys()])('builds a valid message for %s', (type) => {
    const [message] = buildPushMessages({ type, data: samples[type] as Record<string, unknown> }, [
      IPHONE,
    ]);

    expect(message?.title).not.toBe('');
    expect(message?.body).not.toBe('');
    expect(message?.data.url).toMatch(/^gridx:\/\//);
    expect(message?.ttl).toBeGreaterThan(0);
  });

  it.each([
    ['an unknown type', { type: 'nope', data: {} }],
    ['data that does not match the type', { type: 'trade.sold', data: { tradeId: '1' } }],
  ])('fails for good on %s', (_, notification) => {
    expect(() => buildPushMessages(notification, [IPHONE])).toThrow(
      expect.objectContaining({ code: 'render_failed', permanent: true }) as DeliveryError,
    );
  });
});

describe('pushPriority', () => {
  it.each([
    [50, 'high'],
    [40, 'high'],
    [30, 'normal'],
    [10, 'normal'],
  ] as const)('maps %i to %s', (priority, expected) => {
    expect(pushPriority(priority)).toBe(expected);
  });
});

describe('collapseId', () => {
  it('keeps a short group key', () => {
    expect(collapseId('order:7')).toBe('order:7');
  });

  it('shortens a long group key the same way every time', () => {
    const long = `order:${'x'.repeat(100)}`;

    expect(collapseId(long)).toHaveLength(32);
    expect(collapseId(long)).toBe(collapseId(long));
  });
});
