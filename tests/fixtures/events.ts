import { create, toBinary } from '@bufbuild/protobuf';
import {
  OrderUpdateType,
  OrderUpdatedSchema,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_update_events_pb';
import { TradeExecutedSchema } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/trade/v1/trade_events_pb';

import type { ConsumedRecord } from '../../src/consumer/types.js';

export const BUYER = '11111111-1111-4111-8111-111111111111';
export const SELLER = '22222222-2222-4222-8222-222222222222';

export function tradeExecutedBytes(overrides: Partial<Record<string, unknown>> = {}): Buffer {
  const event = create(TradeExecutedSchema, {
    eventId: 'evt-trade-1',
    tradeId: 1n,
    buyerUserId: BUYER,
    sellerUserId: SELLER,
    quantity: 5_000n,
    executionPrice: 250_000n,
    ...overrides,
  });

  return Buffer.from(toBinary(TradeExecutedSchema, event));
}

export function orderUpdatedBytes(
  eventType: OrderUpdateType = OrderUpdateType.FILLED,
  overrides: Partial<Record<string, unknown>> = {},
): Buffer {
  const event = create(OrderUpdatedSchema, {
    eventId: 'evt-order-1',
    eventType,
    orderId: 7n,
    userId: BUYER,
    originalQuantity: 10_000n,
    ...overrides,
  });

  return Buffer.from(toBinary(OrderUpdatedSchema, event));
}

export function record(topic: string, value: Buffer | null, offset = '0'): ConsumedRecord {
  return { topic, partition: 0, offset, key: null, value, headers: {} };
}
