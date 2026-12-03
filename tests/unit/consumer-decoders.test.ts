import { OrderUpdateType } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/order/v1/order_update_events_pb';
import { describe, expect, it } from 'vitest';

import { createDecoders, decodeRecord } from '../../src/consumer/decoders.js';
import { InvalidRecordError } from '../../src/consumer/errors.js';
import { testConfig } from '../fixtures/config.js';
import {
  orderAcceptedBytes,
  orderUpdatedBytes,
  record,
  tradeExecutedBytes,
} from '../fixtures/events.js';

const decoders = createDecoders(testConfig());

describe('decodeRecord', () => {
  it('decodes TradeExecuted from trade.executed', () => {
    const event = decodeRecord(decoders, record('trade.executed', tradeExecutedBytes()));

    expect(event?.name).toBe('trade.executed');
    expect(event?.eventId).toBe('evt-trade-1');
  });

  it('decodes OrderAccepted from order.accepted', () => {
    const event = decodeRecord(decoders, record('order.accepted', orderAcceptedBytes()));

    expect(event?.name).toBe('order.accepted');
    expect(event?.eventId).toBe('evt-order-accepted-1');
  });

  it.each([
    [OrderUpdateType.UPDATED, 'order.updated'],
    [OrderUpdateType.REJECTED, 'order.rejected'],
    [OrderUpdateType.PARTIALLY_FILLED, 'order.partially_filled'],
    [OrderUpdateType.FILLED, 'order.filled'],
    [OrderUpdateType.CANCELLED, 'order.cancelled'],
    [OrderUpdateType.EXPIRED, 'order.expired'],
  ])('names OrderUpdated type %i as %s', (type, name) => {
    expect(decodeRecord(decoders, record('order.state', orderUpdatedBytes(type)))?.name).toBe(name);
  });

  it('returns undefined for a topic it does not know', () => {
    expect(decodeRecord(decoders, record('some.other.topic', Buffer.from('x')))).toBeUndefined();
  });

  it.each([
    ['empty value', record('trade.executed', null)],
    ['bytes that are not protobuf', record('trade.executed', Buffer.from([0xff, 0xff, 0xff]))],
    ['missing buyer_user_id', record('trade.executed', tradeExecutedBytes({ buyerUserId: '' }))],
    ['missing trade_id', record('trade.executed', tradeExecutedBytes({ tradeId: '' }))],
    [
      'OrderAccepted without order_id',
      record('order.accepted', orderAcceptedBytes({ orderId: '' })),
    ],
    [
      'OrderUpdated without order_id',
      record('order.state', orderUpdatedBytes(OrderUpdateType.FILLED, { orderId: '' })),
    ],
    [
      'missing event_id',
      record('order.state', orderUpdatedBytes(OrderUpdateType.FILLED, { eventId: '' })),
    ],
    [
      'UNSPECIFIED event_type',
      record('order.state', orderUpdatedBytes(OrderUpdateType.UNSPECIFIED)),
    ],
  ])('rejects %s as invalid', (_name, invalid) => {
    expect(() => decodeRecord(decoders, invalid)).toThrow(InvalidRecordError);
  });
});
