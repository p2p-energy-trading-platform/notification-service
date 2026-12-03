import { OrderUpdateType } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_update_events_pb';
import { describe, expect, it } from 'vitest';

import { createHandlers } from '../../src/consumer/handlers/index.js';
import type { DomainEvent, OrderUpdateEventName } from '../../src/consumer/types.js';
import { dedupeKey, intentsForEvent } from '../../src/features/notifications/intents.js';
import {
  BUYER,
  EVENT_TIME,
  ORDER_ID,
  orderAccepted,
  orderUpdated,
  SELLER,
  TRADE_ID,
  tradeExecuted,
} from '../fixtures/events.js';

const tradeEvent = (overrides = {}): DomainEvent => ({
  name: 'trade.executed',
  eventId: 'evt-trade-1',
  payload: tradeExecuted(overrides),
});

const orderEvent = (name: OrderUpdateEventName, type: OrderUpdateType): DomainEvent => ({
  name,
  eventId: 'evt-order-1',
  payload: orderUpdated(type),
});

describe('intentsForEvent', () => {
  it('creates trade.sold for the seller and trade.bought for the buyer', () => {
    expect(intentsForEvent(tradeEvent())).toEqual([
      {
        userId: SELLER,
        type: 'trade.sold',
        data: {
          tradeId: TRADE_ID,
          sellOrderId: 'sell-order-1',
          quantityWh: 5_000,
          priceMicroAedPerKwh: 250_000,
        },
        sourceEventId: 'evt-trade-1',
        occurredAt: EVENT_TIME,
      },
      {
        userId: BUYER,
        type: 'trade.bought',
        data: {
          tradeId: TRADE_ID,
          buyOrderId: 'buy-order-1',
          quantityWh: 5_000,
          priceMicroAedPerKwh: 250_000,
        },
        sourceEventId: 'evt-trade-1',
        occurredAt: EVENT_TIME,
      },
    ]);
  });

  it('creates both types when the buyer and the seller are the same user', () => {
    const intents = intentsForEvent(tradeEvent({ buyerUserId: SELLER }));

    expect(intents.map((intent) => [intent.userId, intent.type])).toEqual([
      [SELLER, 'trade.sold'],
      [SELLER, 'trade.bought'],
    ]);
    expect(new Set(intents.map(dedupeKey)).size).toBe(2);
  });

  it('creates order.placed from OrderAccepted', () => {
    const [intent] = intentsForEvent({
      name: 'order.accepted',
      eventId: 'evt-accepted-1',
      payload: orderAccepted(),
    });

    expect(intent).toEqual({
      userId: SELLER,
      type: 'order.placed',
      data: { orderId: ORDER_ID, side: 'sell', quantityWh: 10_000, priceMicroAedPerKwh: 250_000 },
      sourceEventId: 'evt-accepted-1',
      occurredAt: EVENT_TIME,
    });
  });

  it.each([
    ['order.partially_filled', OrderUpdateType.PARTIALLY_FILLED, 6_000],
    ['order.filled', OrderUpdateType.FILLED, 0],
    ['order.cancelled', OrderUpdateType.CANCELLED, 0],
    ['order.expired', OrderUpdateType.EXPIRED, 0],
  ] as const)('creates %s from OrderUpdated', (name, type, remainingWh) => {
    expect(intentsForEvent(orderEvent(name, type))).toEqual([
      {
        userId: BUYER,
        type: name,
        data: { orderId: ORDER_ID, originalWh: 10_000, remainingWh },
        sourceEventId: 'evt-order-1',
        occurredAt: EVENT_TIME,
      },
    ]);
  });

  it.each([
    ['order.updated', OrderUpdateType.UPDATED],
    ['order.rejected', OrderUpdateType.REJECTED],
  ] as const)('creates nothing for %s', (name, type) => {
    expect(intentsForEvent(orderEvent(name, type))).toEqual([]);
  });

  it('uses <type>:<event_id>:<user_id> as the dedupe key', () => {
    const [sold] = intentsForEvent(tradeEvent());

    expect(dedupeKey(sold!)).toBe(`trade.sold:evt-trade-1:${SELLER}`);
  });
});

describe('createHandlers', () => {
  it('registers a handler for every event that creates a notification', () => {
    expect([...createHandlers().keys()].toSorted()).toEqual([
      'order.accepted',
      'order.cancelled',
      'order.expired',
      'order.filled',
      'order.partially_filled',
      'trade.executed',
    ]);
  });
});
