import { create, toBinary } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import {
  OrderAcceptedSchema,
  Side,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_events_pb';
import {
  OrderUpdateType,
  OrderUpdatedSchema,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_update_events_pb';
import { TradeExecutedSchema } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/trade/v1/trade_events_pb';

import type { ConsumedRecord } from '../../src/consumer/types.js';

export const BUYER = '11111111-1111-4111-8111-111111111111';
export const SELLER = '22222222-2222-4222-8222-222222222222';
export const ORDER_ID = '33333333-3333-4333-8333-333333333333';
export const TRADE_ID = '44444444-4444-4444-8444-444444444444';
export const EVENT_TIME = new Date('2026-12-01T18:30:00Z');

export function tradeExecuted(overrides: Partial<Record<string, unknown>> = {}) {
  return create(TradeExecutedSchema, {
    eventId: 'evt-trade-1',
    tradeId: TRADE_ID,
    buyOrderId: 'buy-order-1',
    sellOrderId: 'sell-order-1',
    buyerUserId: BUYER,
    sellerUserId: SELLER,
    quantity: 5_000n,
    executionPrice: 250_000n,
    executedAt: timestampFromDate(EVENT_TIME),
    ...overrides,
  });
}

export function tradeExecutedBytes(overrides: Partial<Record<string, unknown>> = {}): Buffer {
  return Buffer.from(toBinary(TradeExecutedSchema, tradeExecuted(overrides)));
}

export function orderAccepted(overrides: Partial<Record<string, unknown>> = {}) {
  return create(OrderAcceptedSchema, {
    eventId: 'evt-order-accepted-1',
    orderId: ORDER_ID,
    userId: SELLER,
    side: Side.SELL,
    quantity: 10_000n,
    price: 250_000n,
    createdAt: timestampFromDate(EVENT_TIME),
    ...overrides,
  });
}

export function orderAcceptedBytes(overrides: Partial<Record<string, unknown>> = {}): Buffer {
  return Buffer.from(toBinary(OrderAcceptedSchema, orderAccepted(overrides)));
}

export function orderUpdated(
  eventType: OrderUpdateType = OrderUpdateType.FILLED,
  overrides: Partial<Record<string, unknown>> = {},
) {
  return create(OrderUpdatedSchema, {
    eventId: `evt-order-${OrderUpdateType[eventType]}`,
    eventType,
    orderId: ORDER_ID,
    userId: BUYER,
    originalQuantity: 10_000n,
    remainingQuantity: eventType === OrderUpdateType.PARTIALLY_FILLED ? 6_000n : 0n,
    updatedAt: timestampFromDate(EVENT_TIME),
    ...overrides,
  });
}

export function orderUpdatedBytes(
  eventType: OrderUpdateType = OrderUpdateType.FILLED,
  overrides: Partial<Record<string, unknown>> = {},
): Buffer {
  return Buffer.from(toBinary(OrderUpdatedSchema, orderUpdated(eventType, overrides)));
}

export function record(topic: string, value: Buffer | null, offset = '0'): ConsumedRecord {
  return { topic, partition: 0, offset, key: null, value, headers: {} };
}
