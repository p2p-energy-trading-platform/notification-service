import { createSummaryEmail } from '../src/templates/email/render.js';
import { samples } from '../tests/fixtures/notification-samples.js';

export default function Summary() {
  return createSummaryEmail(
    [
      { type: 'trade.sold', category: 'trading', data: samples['trade.sold'] },
      { type: 'trade.bought', category: 'trading', data: samples['trade.bought'] },
      { type: 'order.filled', category: 'trading', data: samples['order.filled'] },
    ],
    {
      webAppUrl: 'http://localhost:3000',
      companyAddress: '[company address]',
      unsubscribeUrl: 'http://localhost:8000/api/v1/notifications/unsubscribe?token=preview',
    },
  ).element;
}
