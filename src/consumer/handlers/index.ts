import type { HandlerRegistry } from './types.js';

// Handlers for trade.executed and order.* are added in the next ticket.
export function createHandlers(): HandlerRegistry {
  return new Map();
}
