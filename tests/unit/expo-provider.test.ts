import { Expo, type ExpoPushMessage } from 'expo-server-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DeliveryError } from '../../src/delivery/errors.js';
import { createExpoPushProvider } from '../../src/infrastructure/push/expo-provider.js';
import type { PushMessage } from '../../src/infrastructure/push/provider.js';

// The real SDK splits the chunks; only its network calls are faked.
const expo = new Expo();
const send = vi.spyOn(expo, 'sendPushNotificationsAsync');
const getReceipts = vi.spyOn(expo, 'getPushNotificationReceiptsAsync');
const acquire = vi.fn<(count: number) => Promise<void>>();

const provider = createExpoPushProvider({ accessToken: 'test', limiter: { acquire }, expo });

const message = (n: number): PushMessage => ({
  to: `ExponentPushToken[${n}]`,
  title: 'Energy sold',
  body: '5 kWh sold',
  data: { url: 'gridx://trades/1' },
  channelId: 'trading',
  ttl: 3600,
  priority: 'high',
});

const httpError = (statusCode: number) =>
  Object.assign(new Error(`HTTP ${statusCode}`), { statusCode });

beforeEach(() => {
  send.mockReset();
  getReceipts.mockReset();
  acquire.mockReset().mockResolvedValue();
  send.mockImplementation(async (chunk: ExpoPushMessage[]) =>
    chunk.map((m) => ({ status: 'ok' as const, id: `ticket-${String(m.to)}` })),
  );
});

describe('send', () => {
  it('sends 250 messages as chunks of 100, 100 and 50', async () => {
    const messages = Array.from({ length: 250 }, (_, n) => message(n));

    const tickets = await provider.send(messages);

    expect(send.mock.calls.map(([chunk]) => chunk.length)).toEqual([100, 100, 50]);
    expect(acquire.mock.calls).toEqual([[100], [100], [50]]); // asks the limiter before each chunk
    expect(tickets).toHaveLength(250);
    expect(tickets[249]).toEqual({ status: 'ok', id: 'ticket-ExponentPushToken[249]' });
  });

  it('keeps ticket errors with the Expo error name', async () => {
    send.mockResolvedValue([
      { status: 'ok', id: 'ticket-1' },
      {
        status: 'error',
        message: 'not a registered push token',
        details: { error: 'DeviceNotRegistered' },
      },
    ]);

    expect(await provider.send([message(1), message(2)])).toEqual([
      { status: 'ok', id: 'ticket-1' },
      { status: 'error', message: 'not a registered push token', error: 'DeviceNotRegistered' },
    ]);
  });

  it('waits for the limiter before sending', async () => {
    acquire.mockRejectedValue(new Error('Redis is down'));

    await expect(provider.send([message(1)])).rejects.toThrow('Redis is down');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    [429, 'push_rate_limited', false],
    [500, 'push_unavailable', false],
    [503, 'push_unavailable', false],
    [401, 'push_unauthorized', true],
    [403, 'push_unauthorized', true],
    [400, 'push_rejected', true],
  ])('maps HTTP %i to %s (permanent: %s)', async (status, code, permanent) => {
    send.mockRejectedValue(httpError(status));

    const error = await provider.send([message(1)]).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(DeliveryError);
    expect(error).toMatchObject({ code, permanent });
  });

  it('retries later when Expo cannot be reached', async () => {
    send.mockRejectedValue(new TypeError('fetch failed'));

    await expect(provider.send([message(1)])).rejects.toMatchObject({
      code: 'push_unavailable',
      permanent: false,
    });
  });
});

describe('getReceipts', () => {
  it('asks for receipts in chunks of 300 and merges them', async () => {
    const ids = Array.from({ length: 450 }, (_, n) => `ticket-${n}`);
    getReceipts.mockImplementation(async (chunk: string[]) =>
      Object.fromEntries(chunk.map((id) => [id, { status: 'ok' as const }])),
    );

    const receipts = await provider.getReceipts(ids);

    expect(getReceipts.mock.calls.map(([chunk]) => chunk.length)).toEqual([300, 150]);
    expect(receipts.size).toBe(450);
  });

  it('keeps receipt errors and leaves out receipts that are not ready', async () => {
    getReceipts.mockResolvedValue({
      'ticket-1': { status: 'ok' },
      'ticket-2': {
        status: 'error',
        message: 'bad credentials',
        details: { error: 'InvalidCredentials' },
      },
    });

    const receipts = await provider.getReceipts(['ticket-1', 'ticket-2', 'ticket-3']);

    expect(receipts.get('ticket-1')).toEqual({ status: 'ok' });
    expect(receipts.get('ticket-2')).toEqual({
      status: 'error',
      message: 'bad credentials',
      error: 'InvalidCredentials',
    });
    expect(receipts.has('ticket-3')).toBe(false);
  });

  it('maps receipt request errors too', async () => {
    getReceipts.mockRejectedValue(httpError(502));

    await expect(provider.getReceipts(['ticket-1'])).rejects.toMatchObject({
      code: 'push_unavailable',
    });
  });
});
