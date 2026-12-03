import { OrderUpdateType } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_update_events_pb';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { InvalidRecordError } from '../../src/consumer/errors.js';
import { createHandlers } from '../../src/consumer/handlers/index.js';
import type { DomainEvent, OrderUpdateEventName } from '../../src/consumer/types.js';
import { DELIVERY_NOTIFY_CHANNEL } from '../../src/features/notifications/create.js';
import {
  BUYER,
  ORDER_ID,
  orderAccepted,
  orderUpdated,
  record,
  SELLER,
  tradeExecuted,
} from '../fixtures/events.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

let pg: TestPostgres;
const handlers = createHandlers();

beforeAll(async () => {
  pg = await startPostgres();
});

afterAll(async () => {
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  await pg.sql`TRUNCATE notifications, notification_preferences CASCADE`;
});

async function handle(event: DomainEvent) {
  await pg.sql.begin(async (tx) => {
    await handlers.get(event.name)!(event, { tx, record: record('test', null) });
  });
}

const trade = (overrides = {}): DomainEvent => ({
  name: 'trade.executed',
  eventId: 'evt-trade-1',
  payload: tradeExecuted(overrides),
});

const orderUpdate = (name: OrderUpdateEventName, type: OrderUpdateType): DomainEvent => ({
  name,
  eventId: `evt-${name}`,
  payload: orderUpdated(type),
});

interface NotificationRow {
  id: string;
  userId: string;
  type: string;
  body: string;
  groupKey: string;
  dedupeKey: string;
  readAt: Date | null;
}

async function notifications() {
  return pg.sql<NotificationRow[]>`
    SELECT id, user_id AS "userId", type, body, group_key AS "groupKey",
           dedupe_key AS "dedupeKey", read_at AS "readAt"
    FROM notifications
    ORDER BY type
  `;
}

async function deliveries(type: string) {
  return pg.sql<{ channel: string; status: string; skipReason: string | null; priority: number }[]>`
    SELECT d.channel, d.status, d.skip_reason AS "skipReason", d.priority
    FROM notification_deliveries d
    JOIN notifications n ON n.id = d.notification_id
    WHERE n.type = ${type}
    ORDER BY d.channel
  `;
}

describe('trade and order notifications (real PostgreSQL)', () => {
  it('creates trade.sold for the seller and trade.bought for the buyer', async () => {
    await handle(trade());

    expect(await notifications()).toMatchObject([
      {
        userId: BUYER,
        type: 'trade.bought',
        groupKey: 'order:buy-order-1',
        dedupeKey: `trade.bought:evt-trade-1:${BUYER}`,
        readAt: null,
      },
      {
        userId: SELLER,
        type: 'trade.sold',
        body: 'You sold 5 kWh at AED 0.25/kWh.',
        groupKey: 'order:sell-order-1',
        dedupeKey: `trade.sold:evt-trade-1:${SELLER}`,
        readAt: null,
      },
    ]);
  });

  it('writes one delivery per channel and records disabled channels as skipped', async () => {
    await handle(trade());

    expect(await deliveries('trade.sold')).toEqual([
      { channel: 'in_app', status: 'pending', skipReason: null, priority: 50 },
      { channel: 'email', status: 'skipped', skipReason: 'preference_off', priority: 50 },
      { channel: 'push', status: 'pending', skipReason: null, priority: 50 },
    ]);
  });

  it('creates both notifications for a self-trade', async () => {
    await handle(trade({ buyerUserId: SELLER }));

    const rows = await notifications();
    expect(rows.map((row) => [row.userId, row.type])).toEqual([
      [SELLER, 'trade.bought'],
      [SELLER, 'trade.sold'],
    ]);
  });

  it('creates nothing new when the same event is processed again', async () => {
    await handle(trade());
    await handle(trade());

    expect(await notifications()).toHaveLength(2);
    expect(await deliveries('trade.sold')).toHaveLength(3);
  });

  it('stores the inbox item as read when the user turned in-app off', async () => {
    await pg.sql`
      INSERT INTO notification_preferences (user_id, category, channel, enabled)
      VALUES (${SELLER}, 'trading', 'in_app', false)
    `;

    await handle(trade());

    const sold = (await notifications()).find((row) => row.type === 'trade.sold');
    expect(sold?.readAt).toBeInstanceOf(Date);
    expect(await deliveries('trade.sold')).toContainEqual(
      expect.objectContaining({
        channel: 'in_app',
        status: 'skipped',
        skipReason: 'preference_off',
      }),
    );
  });

  it('creates order.placed from OrderAccepted with an in-app delivery only', async () => {
    await handle({ name: 'order.accepted', eventId: 'evt-accepted-1', payload: orderAccepted() });

    expect(await notifications()).toMatchObject([
      { userId: SELLER, type: 'order.placed', groupKey: `order:${ORDER_ID}` },
    ]);
    expect(await deliveries('order.placed')).toEqual([
      { channel: 'in_app', status: 'pending', skipReason: null, priority: 10 },
    ]);
  });

  it('shows the filled percentage and never emails a partial fill', async () => {
    await handle(orderUpdate('order.partially_filled', OrderUpdateType.PARTIALLY_FILLED));

    expect(await notifications()).toMatchObject([
      { body: '40% filled: 4 kWh of 10 kWh. 6 kWh still open.' },
    ]);
    expect((await deliveries('order.partially_filled')).map((row) => row.channel)).toEqual([
      'in_app',
      'push',
    ]);
  });

  it('stores a late partial fill after a final state but skips its push', async () => {
    await handle(orderUpdate('order.filled', OrderUpdateType.FILLED));
    await handle(orderUpdate('order.partially_filled', OrderUpdateType.PARTIALLY_FILLED));

    expect(await notifications()).toHaveLength(2);
    expect(await deliveries('order.partially_filled')).toEqual([
      { channel: 'in_app', status: 'pending', skipReason: null, priority: 30 },
      { channel: 'push', status: 'skipped', skipReason: 'superseded', priority: 30 },
    ]);
  });

  it('rejects an event whose user id is not a UUID as invalid', async () => {
    await expect(handle(trade({ sellerUserId: 'not-a-uuid' }))).rejects.toThrow(InvalidRecordError);
    expect(await notifications()).toHaveLength(0);
  });

  it('wakes the workers with NOTIFY only after the transaction commits', async () => {
    const received: string[] = [];
    const listener = await pg.sql.listen(DELIVERY_NOTIFY_CHANNEL, (payload) => {
      received.push(payload);
    });

    await expect(
      pg.sql.begin(async (tx) => {
        await handlers.get('trade.executed')!(trade(), { tx, record: record('test', null) });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(received).toHaveLength(0);

    await handle(trade());
    await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5_000 });

    await listener.unlisten();
  });
});
