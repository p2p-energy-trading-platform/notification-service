import { z } from 'zod';

import { defineNotificationType } from '../define.js';
import { ALL_CHANNELS, id, microAed, TRADING_PUSH, VIEW_TRADES, wh } from './shared.js';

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
  email: (d, f) => ({
    subject: `You bought ${f.energy(d.quantityWh)} on GridX`,
    heading: 'Energy bought',
    body: `You bought ${f.energy(d.quantityWh)} at ${f.pricePerKwh(d.priceMicroAedPerKwh)}.`,
    details: [
      { label: 'Energy', value: f.energy(d.quantityWh) },
      { label: 'Price', value: f.pricePerKwh(d.priceMicroAedPerKwh) },
      { label: 'Trade ID', value: d.tradeId },
    ],
    button: VIEW_TRADES,
  }),
});
