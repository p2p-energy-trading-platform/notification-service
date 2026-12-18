import { z } from 'zod';

import { defineNotificationType } from '../define.js';
import { ALL_CHANNELS, id, TRADING_PUSH, VIEW_ORDERS, wh } from './shared.js';

export const orderCancelled = defineNotificationType({
  type: 'order.cancelled',
  category: 'trading',
  priority: 40,
  channels: ALL_CHANNELS,
  schema: z.object({
    orderId: id,
    originalWh: wh,
    remainingWh: wh,
  }),
  inApp: (d, f) => ({
    title: 'Order cancelled',
    body: `Your order was cancelled. ${f.energy(d.remainingWh)} of ${f.energy(d.originalWh)} was not filled.`,
    actionUrl: `/orders/${d.orderId}`,
  }),
  push: (d, f) => ({
    title: 'Order cancelled',
    body: `${f.energy(d.remainingWh)} not filled`,
    url: `gridx://orders/${d.orderId}`,
  }),
  pushOptions: { ...TRADING_PUSH, groupKey: (d) => `order:${d.orderId}` },
  email: (d, f) => ({
    subject: 'Your GridX order was cancelled',
    heading: 'Order cancelled',
    body: `Your order was cancelled. ${f.energy(d.remainingWh)} of ${f.energy(d.originalWh)} was not filled.`,
    details: [
      { label: 'Filled', value: f.energy(d.originalWh - d.remainingWh) },
      { label: 'Not filled', value: f.energy(d.remainingWh) },
      { label: 'Order ID', value: d.orderId },
    ],
    button: VIEW_ORDERS,
  }),
});
