import type postgres from 'postgres';

import type { ConsumedRecord, DomainEvent } from '../types.js';

export interface HandlerContext {
  // Every write must use this transaction, so the offset is committed only after it succeeds.
  tx: postgres.TransactionSql;
  record: ConsumedRecord;
}

export type EventHandler = (event: DomainEvent, context: HandlerContext) => Promise<void>;

// Key: DomainEvent name, e.g. 'trade.executed' or 'order.filled'.
export type HandlerRegistry = ReadonlyMap<string, EventHandler>;
