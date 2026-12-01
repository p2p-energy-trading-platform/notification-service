import { z } from 'zod';

import { defineNotificationType } from '../define.js';
import { id, microAed, TRADING_PUSH, wh } from './shared.js';

export const orderPlaced = defineNotificationType({
  type: 'order.placed',
  category: 'trading',
  priority: 10,
  channels: ['in_app'],
  schema: z.object({
    orderId: id,
    side: z.enum(['buy', 'sell']),
    quantityWh: wh,
    priceMicroAedPerKwh: microAed,
  }),
  inApp: (d, f) => ({
    title: d.side === 'buy' ? 'Buy order placed' : 'Sell order placed',
    body: `Your order to ${d.side} ${f.energy(d.quantityWh)} at ${f.pricePerKwh(d.priceMicroAedPerKwh)} is live.`,
    actionUrl: `/orders/${d.orderId}`,
  }),
  push: (d, f) => ({
    title: d.side === 'buy' ? 'Buy order placed' : 'Sell order placed',
    body: `${f.energy(d.quantityWh)} at ${f.pricePerKwh(d.priceMicroAedPerKwh)}`,
    url: `gridx://orders/${d.orderId}`,
  }),
  pushOptions: { ...TRADING_PUSH, groupKey: (d) => `order:${d.orderId}` },
});
