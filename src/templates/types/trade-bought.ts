import { z } from 'zod';

import { defineNotificationType } from '../define.js';
import { ALL_CHANNELS, id, microAed, TRADING_PUSH, wh } from './shared.js';

export const tradeBought = defineNotificationType({
  type: 'trade.bought',
  category: 'trading',
  priority: 50,
  channels: ALL_CHANNELS,
  schema: z.object({
    tradeId: id,
    buyOrderId: id,
    quantityWh: wh,
    priceMicroAedPerKwh: microAed,
  }),
  inApp: (d, f) => ({
    title: 'Energy bought',
    body: `You bought ${f.energy(d.quantityWh)} at ${f.pricePerKwh(d.priceMicroAedPerKwh)}.`,
    actionUrl: `/trades/${d.tradeId}`,
  }),
  push: (d, f) => ({
    title: 'Energy bought',
    body: `${f.energy(d.quantityWh)} bought at ${f.pricePerKwh(d.priceMicroAedPerKwh)}`,
    url: `gridx://trades/${d.tradeId}`,
  }),
  pushOptions: { ...TRADING_PUSH, groupKey: (d) => `order:${d.buyOrderId}` },
});
