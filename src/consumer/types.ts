import type { OrderAccepted } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_events_pb';
import type {
  OrderUpdated,
  OrderUpdateType,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_update_events_pb';
import type { TradeExecuted } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/trade/v1/trade_events_pb';

export interface ConsumedRecord {
  topic: string;
  partition: number;
  offset: string;
  key: Buffer | null;
  value: Buffer | null;
  headers: Record<string, string>;
}

// e.g. OrderUpdateType.PARTIALLY_FILLED -> 'order.partially_filled'
export type OrderUpdateEventName =
  | `order.${Lowercase<keyof typeof OrderUpdateType>}`
  | 'order.unknown';

export type DomainEvent =
  | { name: 'trade.executed'; eventId: string; payload: TradeExecuted }
  | { name: 'order.accepted'; eventId: string; payload: OrderAccepted }
  | { name: OrderUpdateEventName; eventId: string; payload: OrderUpdated };

export type ProcessResult = 'ok' | 'skipped' | 'dlq';
