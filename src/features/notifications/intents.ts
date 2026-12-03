import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt';
import {
  type OrderAccepted,
  Side,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_events_pb';
import type { OrderUpdated } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_update_events_pb';
import type { TradeExecuted } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/trade/v1/trade_events_pb';

import type { DomainEvent, OrderUpdateEventName } from '../../consumer/types.js';

export interface NotificationIntent {
  userId: string;
  type: string;
  data: Record<string, unknown>;
  sourceEventId: string;
  occurredAt: Date;
}

export function dedupeKey(intent: NotificationIntent): string {
  return `${intent.type}:${intent.sourceEventId}:${intent.userId}`;
}

const ORDER_UPDATE_TYPES: Partial<Record<OrderUpdateEventName, string>> = {
  'order.partially_filled': 'order.partially_filled',
  'order.filled': 'order.filled',
  'order.cancelled': 'order.cancelled',
  'order.expired': 'order.expired',
};

const SIDES: Partial<Record<Side, string>> = { [Side.BUY]: 'buy', [Side.SELL]: 'sell' };

const occurredAt = (timestamp: Timestamp | undefined) =>
  timestamp ? timestampDate(timestamp) : new Date();

function tradeIntents(eventId: string, trade: TradeExecuted): NotificationIntent[] {
  const quantityWh = Number(trade.quantity);
  const priceMicroAedPerKwh = Number(trade.executionPrice);
  const at = occurredAt(trade.executedAt);

  return [
    {
      userId: trade.sellerUserId,
      type: 'trade.sold',
      data: {
        tradeId: trade.tradeId,
        sellOrderId: trade.sellOrderId,
        quantityWh,
        priceMicroAedPerKwh,
      },
      sourceEventId: eventId,
      occurredAt: at,
    },
    {
      userId: trade.buyerUserId,
      type: 'trade.bought',
      data: {
        tradeId: trade.tradeId,
        buyOrderId: trade.buyOrderId,
        quantityWh,
        priceMicroAedPerKwh,
      },
      sourceEventId: eventId,
      occurredAt: at,
    },
  ];
}

function orderPlacedIntent(eventId: string, order: OrderAccepted): NotificationIntent {
  return {
    userId: order.userId,
    type: 'order.placed',
    data: {
      orderId: order.orderId,
      side: SIDES[order.side],
      quantityWh: Number(order.quantity),
      priceMicroAedPerKwh: Number(order.price),
    },
    sourceEventId: eventId,
    occurredAt: occurredAt(order.createdAt),
  };
}

function orderUpdateIntents(
  name: OrderUpdateEventName,
  eventId: string,
  update: OrderUpdated,
): NotificationIntent[] {
  const type = ORDER_UPDATE_TYPES[name];

  if (!type) {
    return [];
  }

  return [
    {
      userId: update.userId,
      type,
      data: {
        orderId: update.orderId,
        originalWh: Number(update.originalQuantity),
        remainingWh: Number(update.remainingQuantity),
      },
      sourceEventId: eventId,
      occurredAt: occurredAt(update.updatedAt),
    },
  ];
}

export function intentsForEvent(event: DomainEvent): NotificationIntent[] {
  switch (event.name) {
    case 'trade.executed':
      return tradeIntents(event.eventId, event.payload);
    case 'order.accepted':
      return [orderPlacedIntent(event.eventId, event.payload)];
    default:
      return orderUpdateIntents(event.name, event.eventId, event.payload);
  }
}

export const NOTIFYING_EVENTS: readonly DomainEvent['name'][] = [
  'trade.executed',
  'order.accepted',
  ...(Object.keys(ORDER_UPDATE_TYPES) as OrderUpdateEventName[]),
];
