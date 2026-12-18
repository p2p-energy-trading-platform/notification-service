import { z } from 'zod';

import { defineNotificationType } from '../define.js';
import { ALL_CHANNELS, id, TRADING_PUSH, VIEW_ORDERS, wh } from './shared.js';

export const orderFilled = defineNotificationType({
  type: 'order.filled',
  category: 'trading',
  priority: 40,
  channels: ALL_CHANNELS,
  schema: z.object({
    orderId: id,
    originalWh: wh,
  }),
  inApp: (d, f) => ({
    title: 'Order filled',
    body: `Your order for ${f.energy(d.originalWh)} is fully filled.`,
    actionUrl: `/orders/${d.orderId}`,
  }),
  push: (d, f) => ({
    title: 'Order filled',
    body: `${f.energy(d.originalWh)} fully filled`,
    url: `gridx://orders/${d.orderId}`,
  }),
  pushOptions: { ...TRADING_PUSH, groupKey: (d) => `order:${d.orderId}` },
  email: (d, f) => ({
    subject: `Your order for ${f.energy(d.originalWh)} is filled`,
    heading: 'Order filled',
    body: `Your order for ${f.energy(d.originalWh)} is fully filled.`,
    details: [
      { label: 'Filled', value: f.energy(d.originalWh) },
      { label: 'Order ID', value: d.orderId },
    ],
    button: VIEW_ORDERS,
  }),
});
