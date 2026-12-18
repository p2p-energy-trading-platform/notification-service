export const samples: Record<string, unknown> = {
  'trade.sold': {
    tradeId: '101',
    sellOrderId: '7',
    quantityWh: 5_000,
    priceMicroAedPerKwh: 250_000,
  },
  'trade.bought': {
    tradeId: '101',
    buyOrderId: '8',
    quantityWh: 5_000,
    priceMicroAedPerKwh: 250_000,
  },
  'order.placed': {
    orderId: '7',
    side: 'sell',
    quantityWh: 10_000,
    priceMicroAedPerKwh: 250_000,
  },
  'order.partially_filled': { orderId: '7', originalWh: 10_000, remainingWh: 6_000 },
  'order.filled': { orderId: '7', originalWh: 10_000 },
  'order.cancelled': { orderId: '7', originalWh: 10_000, remainingWh: 4_000 },
  'order.expired': { orderId: '7', originalWh: 10_000, remainingWh: 2_500 },
};
