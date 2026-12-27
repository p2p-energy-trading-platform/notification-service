import { Expo, type ExpoPushReceipt, type ExpoPushTicket } from 'expo-server-sdk';

import { DeliveryError } from '../../delivery/errors.js';
import type { PushProvider, PushReceipt, PushTicket } from './provider.js';
import type { PushRateLimiter } from './rate-limiter.js';

type ExpoClient = Pick<
  Expo,
  | 'chunkPushNotifications'
  | 'sendPushNotificationsAsync'
  | 'chunkPushNotificationReceiptIds'
  | 'getPushNotificationReceiptsAsync'
>;

export interface ExpoPushProviderOptions {
  accessToken: string;
  limiter: PushRateLimiter;
  expo?: ExpoClient; 
}

function statusCode(error: unknown): number | undefined {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;

  return typeof status === 'number' ? status : undefined;
}

function toDeliveryError(error: unknown): DeliveryError {
  const status = statusCode(error);
  const message = error instanceof Error ? error.message : 'Expo request failed';

  if (status === 429) {
    return new DeliveryError(message, {
      permanent: false,
      code: 'push_rate_limited',
      cause: error,
    });
  }

  if (status === 401 || status === 403) {
    return new DeliveryError(message, { permanent: true, code: 'push_unauthorized', cause: error }); // wrong EXPO_ACCESS_TOKEN
  }

  if (status !== undefined && status >= 400 && status < 500) {
    return new DeliveryError(message, { permanent: true, code: 'push_rejected', cause: error });
  }

  return new DeliveryError(message, { permanent: false, code: 'push_unavailable', cause: error }); // 5xx, timeout, no connection
}

function errorResult(item: Extract<ExpoPushTicket, { status: 'error' }>) {
  return {
    status: 'error' as const,
    message: item.message,
    ...(item.details?.error !== undefined && { error: item.details.error }), // e.g. 'DeviceNotRegistered'
  };
}

const toTicket = (ticket: ExpoPushTicket): PushTicket =>
  ticket.status === 'ok' ? { status: 'ok', id: ticket.id } : errorResult(ticket);

const toReceipt = (receipt: ExpoPushReceipt): PushReceipt =>
  receipt.status === 'ok' ? { status: 'ok' } : errorResult(receipt);

export function createExpoPushProvider(options: ExpoPushProviderOptions): PushProvider {
  const { limiter } = options;
  const expo = options.expo ?? new Expo({ accessToken: options.accessToken });

  return {
    async send(messages) {
      const tickets: PushTicket[] = [];

      for (const chunk of expo.chunkPushNotifications(messages)) {
        await limiter.acquire(chunk.length);

        try {
          const sent = await expo.sendPushNotificationsAsync(chunk);
          tickets.push(...sent.map(toTicket));
        } catch (error) {
          throw toDeliveryError(error);
        }
      }

      return tickets;
    },

    async getReceipts(ticketIds) {
      const receipts = new Map<string, PushReceipt>();

      for (const chunk of expo.chunkPushNotificationReceiptIds(ticketIds)) {
        try {
          const found = await expo.getPushNotificationReceiptsAsync(chunk);

          for (const [id, receipt] of Object.entries(found)) {
            receipts.set(id, toReceipt(receipt));
          }
        } catch (error) {
          throw toDeliveryError(error);
        }
      }

      return receipts;
    },
  };
}
