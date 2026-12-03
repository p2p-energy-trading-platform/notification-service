import { describe, expect, it, vi } from 'vitest';

import { createDecoders } from '../../src/consumer/decoders.js';
import { type DlqPublisher, toDlqMessage } from '../../src/consumer/dlq.js';
import { InvalidRecordError } from '../../src/consumer/errors.js';
import type { EventHandler } from '../../src/consumer/handlers/types.js';
import { createRecordProcessor } from '../../src/consumer/processor.js';
import { RetryBackoff } from '../../src/consumer/retry-backoff.js';
import type { DbClient } from '../../src/infrastructure/database/client.js';
import { testConfig } from '../fixtures/config.js';
import { record, tradeExecutedBytes } from '../fixtures/events.js';

function fakeDb(begin: () => Promise<unknown> = async () => undefined) {
  return {
    begin: vi.fn<(fn: (tx: unknown) => Promise<void>) => Promise<unknown>>(async (fn) => {
      await begin();
      await fn({});
    }),
  };
}

function setup(handlers: Record<string, EventHandler>, db = fakeDb()) {
  const dlq = { publish: vi.fn<DlqPublisher['publish']>(async () => undefined) };

  const processRecord = createRecordProcessor({
    db: () => db as unknown as DbClient,
    decoders: createDecoders(testConfig()),
    handlers: new Map(Object.entries(handlers)),
    dlq,
  });

  return { processRecord, dlq, db };
}

describe('processRecord', () => {
  it('runs the handler in a transaction and returns ok', async () => {
    const handler = vi.fn<EventHandler>(async () => undefined);
    const { processRecord, db } = setup({ 'trade.executed': handler });

    expect(await processRecord(record('trade.executed', tradeExecutedBytes()))).toBe('ok');
    expect(db.begin).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
  });

  it('skips an event type that has no handler', async () => {
    const { processRecord, db } = setup({});

    expect(await processRecord(record('trade.executed', tradeExecutedBytes()))).toBe('skipped');
    expect(db.begin).not.toHaveBeenCalled();
  });

  it('skips a topic it does not know', async () => {
    const { processRecord } = setup({});

    expect(await processRecord(record('unknown.topic', Buffer.from('x')))).toBe('skipped');
  });

  it('sends an undecodable record to the DLQ and continues', async () => {
    const { processRecord, dlq } = setup({ 'trade.executed': async () => undefined });
    const broken = record('trade.executed', Buffer.from([0xff, 0xff]), '42');

    expect(await processRecord(broken)).toBe('dlq');
    expect(dlq.publish).toHaveBeenCalledWith(broken, expect.any(Error));
  });

  it('sends a record to the DLQ when the handler finds its data invalid', async () => {
    const { processRecord, dlq } = setup({
      'trade.executed': async () => {
        throw new InvalidRecordError('user id is not a UUID');
      },
    });

    expect(await processRecord(record('trade.executed', tradeExecutedBytes()))).toBe('dlq');
    expect(dlq.publish).toHaveBeenCalledWith(expect.anything(), expect.any(InvalidRecordError));
  });

  it('throws when PostgreSQL is down, so the record is retried and not skipped', async () => {
    const db = fakeDb(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    const { processRecord, dlq } = setup({ 'trade.executed': async () => undefined }, db);

    await expect(processRecord(record('trade.executed', tradeExecutedBytes()))).rejects.toThrow(
      'ECONNREFUSED',
    );
    expect(dlq.publish).not.toHaveBeenCalled();
  });

  it('throws when the DLQ cannot be reached, so the broken record is not lost', async () => {
    const { processRecord, dlq } = setup({});
    dlq.publish.mockRejectedValueOnce(new Error('broker down'));

    await expect(processRecord(record('trade.executed', Buffer.from([0xff])))).rejects.toThrow(
      'broker down',
    );
  });
});

describe('toDlqMessage', () => {
  it('keeps the original bytes and adds the source headers', () => {
    const source = {
      ...record('trade.executed', Buffer.from([1, 2, 3]), '42'),
      partition: 3,
      key: Buffer.from('k'),
      headers: { traceparent: 'abc' },
    };

    expect(toDlqMessage(source, new Error('Cannot decode protobuf'))).toEqual({
      key: Buffer.from('k'),
      value: Buffer.from([1, 2, 3]),
      headers: {
        traceparent: 'abc',
        'x-error': 'Cannot decode protobuf',
        'x-source-topic': 'trade.executed',
        'x-source-partition': '3',
        'x-source-offset': '42',
      },
    });
  });
});

describe('RetryBackoff', () => {
  it('doubles the delay per attempt up to the max, per partition', () => {
    const backoff = new RetryBackoff(1_000, 5_000);

    expect([1, 2, 3, 4].map(() => backoff.next('p0'))).toEqual([1_000, 2_000, 4_000, 5_000]);
    expect(backoff.next('p1')).toBe(1_000);

    backoff.reset('p0');
    expect(backoff.next('p0')).toBe(1_000);
  });
});
