import { createEmail } from '../src/templates/email/render.js';
import { samples } from '../tests/fixtures/notification-samples.js';

// Sample data for `npm run email:preview`. These files are never sent.
export function previewEmail(type: string) {
  return createEmail(type, samples[type], {
    webAppUrl: 'http://localhost:3000',
    companyAddress: '[company address]',
    unsubscribeUrl: 'http://localhost:8000/api/v1/notifications/unsubscribe?token=preview',
  }).element;
}
