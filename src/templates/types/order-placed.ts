import { z } from 'zod';

import { defineNotificationType } from '../define.js';
import { id, microAed, TRADING_PUSH, VIEW_ORDERS, wh } from './shared.js';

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
  email: (d, f) => ({
    subject: `Your ${d.side} order for ${f.energy(d.quantityWh)} is live`,
    heading: d.side === 'buy' ? 'Buy order placed' : 'Sell order placed',
    body: `Your order to ${d.side} ${f.energy(d.quantityWh)} at ${f.pricePerKwh(d.priceMicroAedPerKwh)} is live.`,
    details: [
      { label: 'Energy', value: f.energy(d.quantityWh) },
      { label: 'Price', value: f.pricePerKwh(d.priceMicroAedPerKwh) },
      { label: 'Order ID', value: d.orderId },
    ],
    button: VIEW_ORDERS,
  }),
});
