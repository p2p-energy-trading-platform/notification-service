import type { RealtimeUserEvent } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import { describe, expect, it, vi } from 'vitest';

import { createInAppSender } from '../../src/delivery/channels/in-app.js';
import type { DeliveryJob } from '../../src/delivery/types.js';
import type { DbClient } from '../../src/infrastructure/database/client.js';
import { notificationAllRead, notificationRead } from '../../src/realtime/events.js';

const job: DeliveryJob = {
  id: 'job-1',
  notificationId: 'n-1',
  userId: 'u-1',
  channel: 'in_app',
  priority: 50,
  attempts: 1,
};

const row = {
  id: 'n-1',
  type: 'trade.sold',
  category: 'trading',
  title: 'Energy sold',
  body: 'You sold 4 kWh',
  data: { tradeId: 't-1' },
  actionUrl: null,
  occurredAt: new Date('2026-12-14T08:30:00Z'),
  readAt: null,
};

type Publish = (event: RealtimeUserEvent) => Promise<void>;

function setup(rows: unknown[], publish: Publish = async () => undefined) {
  const publisher = { publish: vi.fn<Publish>(publish) };
  const sender = createInAppSender({
    db: () => (async () => rows) as unknown as DbClient,
    unreadCounter: { get: async () => 0, refresh: async () => 3 },
    publisher,
  });

  return { sender, publisher };
}

describe('in-app sender', () => {
  it('publishes notification.created with the unread count', async () => {
    const { sender, publisher } = setup([row]);

    await sender.send(job);

    expect(publisher.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'job-1',
        schemaVersion: 1,
        type: 'notification.created',
        userId: 'u-1',
        unreadCount: 3,
        notification: expect.objectContaining({ id: 'n-1', title: 'Energy sold' }),
      }),
    );
  });

  it('keeps the same event id when a job is retried', async () => {
    const { sender, publisher } = setup([row]);

    await sender.send(job);
    await sender.send({ ...job, attempts: 2 });

    expect(publisher.publish.mock.calls.map(([event]) => event.eventId)).toEqual([
      'job-1',
      'job-1',
    ]);
  });

  it('retries when Kafka is unavailable', async () => {
    const { sender } = setup([row], async () => {
      throw new Error('broker down');
    });

    await expect(sender.send(job)).rejects.toMatchObject({
      permanent: false,
      code: 'kafka_unavailable',
    });
  });

  it('does not publish an archived notification', async () => {
    const { sender, publisher } = setup([]);

    await expect(sender.send(job)).rejects.toMatchObject({
      permanent: true,
      code: 'notification_gone',
    });
    expect(publisher.publish).not.toHaveBeenCalled();
  });
});

describe('read events', () => {
  it('give every event its own id', () => {
    const events = [
      notificationRead('u-1', ['n-1'], 2),
      notificationRead('u-1', ['n-1'], 2),
      notificationAllRead('u-1', 0),
    ];

    expect(new Set(events.map((event) => event.eventId)).size).toBe(3);
  });
});
