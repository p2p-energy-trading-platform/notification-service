// Sends one sample email through Mailtrap, to check the API key and how the email looks.
// Usage: npm run email:send-test -- you@example.com
import { config } from '../src/config/env.js';
import { createMailtrapProvider } from '../src/infrastructure/email/mailtrap-provider.js';
import { renderEmail } from '../src/templates/email/render.js';
import { samples } from '../tests/fixtures/notification-samples.js';

const to = process.argv[2];

if (!to) {
  console.error('Usage: npm run email:send-test -- you@example.com');
  process.exit(1);
}

const email = await renderEmail('trade.sold', samples['trade.sold'], {
  webAppUrl: config.FRONTEND_BASE_URL,
  companyAddress: config.COMPANY_ADDRESS,
});

const { messageId } = await createMailtrapProvider(config).send({
  to: { email: to },
  ...email,
  headers: { 'X-GridX-Delivery-Id': 'test-email' },
});

console.log(
  `Sent "${email.subject}" (${config.MAILTRAP_SANDBOX ? 'sandbox inbox' : 'real delivery'}), message ID: ${messageId ?? 'none'}`,
);
