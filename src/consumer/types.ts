import type { OrderUpdated } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_update_events_pb';
import type { TradeExecuted } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/trade/v1/trade_events_pb';

export interface ConsumedRecord {
  topic: string;
  partition: number;
  offset: string;
  key: Buffer | null;
  value: Buffer | null;
  headers: Record<string, string>;
}

export type DomainEvent =
  | { name: 'trade.executed'; eventId: string; payload: TradeExecuted }
  | { name: `order.${string}`; eventId: string; payload: OrderUpdated };

export type ProcessResult = 'ok' | 'skipped' | 'dlq';
