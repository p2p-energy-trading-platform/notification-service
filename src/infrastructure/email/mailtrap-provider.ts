import { MailtrapClient } from 'mailtrap';

import type { AppConfig } from '../../config/types.js';
import { DeliveryError } from '../../delivery/errors.js';
import type { EmailProvider } from './provider.js';

type MailtrapConfig = Pick<
  AppConfig,
  | 'MAILTRAP_API_KEY'
  | 'MAILTRAP_FROM_EMAIL'
  | 'MAILTRAP_FROM_NAME'
  | 'MAILTRAP_SANDBOX'
  | 'MAILTRAP_INBOX_ID'
>;

const REJECTED_STATUSES = new Set([400, 413, 422]);

export function createMailtrapClient(config: MailtrapConfig): MailtrapClient {
  return new MailtrapClient({
    token: config.MAILTRAP_API_KEY,
    sandbox: config.MAILTRAP_SANDBOX,
    ...(config.MAILTRAP_INBOX_ID !== undefined && { testInboxId: config.MAILTRAP_INBOX_ID }),
  });
}

function httpStatus(error: unknown): number | undefined {
  const cause = (error as { cause?: { response?: { status?: number } } }).cause;

  return cause?.response?.status;
}

function errorCode(status: number | undefined): string {
  if (status === undefined) return 'email_unavailable'; // timeout or no connection
  if (REJECTED_STATUSES.has(status)) return 'email_rejected';
  if (status === 401 || status === 403) return 'email_unauthorized'; // wrong API key or domain
  if (status === 429) return 'email_rate_limited';

  return 'email_unavailable';
}

function toDeliveryError(error: unknown, recipient: string): DeliveryError {
  const status = httpStatus(error);
  const reason = error instanceof Error ? error.message : String(error);

  return new DeliveryError(
    `Mailtrap error (${status ?? 'no response'}): ${reason.replaceAll(recipient, '[recipient]')}`,
    {
      permanent: status !== undefined && REJECTED_STATUSES.has(status),
      code: errorCode(status),
    },
  );
}

export function createMailtrapProvider(
  config: MailtrapConfig,
  client = createMailtrapClient(config),
): EmailProvider {
  const from = { email: config.MAILTRAP_FROM_EMAIL, name: config.MAILTRAP_FROM_NAME };

  return {
    async send({ to, ...content }) {
      try {
        const response = await client.send({ from, to: [to], ...content });
        const messageId = response.message_ids[0];

        return messageId === undefined ? {} : { messageId };
      } catch (error) {
        throw toDeliveryError(error, to.email);
      }
    },
  };
}
