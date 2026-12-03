import { z } from 'zod';

import { defineNotificationType } from '../define.js';
import { id, TRADING_PUSH, wh } from './shared.js';

export const orderPartiallyFilled = defineNotificationType({
  type: 'order.partially_filled',
  category: 'trading',
  priority: 30,
  channels: ['in_app', 'push'],
  schema: z.object({
    orderId: id,
    originalWh: wh,
    remainingWh: wh,
  }),
  inApp: (d, f) => ({
    title: 'Order partially filled',
    body: `${f.percent(d.originalWh - d.remainingWh, d.originalWh)} filled: ${f.energy(d.originalWh - d.remainingWh)} of ${f.energy(d.originalWh)}. ${f.energy(d.remainingWh)} still open.`,
    actionUrl: `/orders/${d.orderId}`,
  }),
  push: (d, f) => ({
    title: 'Order partially filled',
    body: `${f.percent(d.originalWh - d.remainingWh, d.originalWh)} filled (${f.energy(d.originalWh - d.remainingWh)} of ${f.energy(d.originalWh)})`,
    url: `gridx://orders/${d.orderId}`,
  }),
  pushOptions: { ...TRADING_PUSH, groupKey: (d) => `order:${d.orderId}` },
});
