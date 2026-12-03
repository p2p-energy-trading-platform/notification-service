import type { DbClient } from '../infrastructure/database/client.js';
import { decodeRecord, type createDecoders } from './decoders.js';
import type { DlqPublisher } from './dlq.js';
import { InvalidRecordError } from './errors.js';
import type { HandlerRegistry } from './handlers/types.js';
import type { ConsumedRecord, ProcessResult } from './types.js';

export interface RecordProcessorDeps {
  db: () => DbClient;
  decoders: ReturnType<typeof createDecoders>;
  handlers: HandlerRegistry;
  dlq: DlqPublisher;
}

// Returns when the record is done and its offset can be committed.
// Throws on transient errors (e.g. PostgreSQL down): the record must be retried, not skipped.
export function createRecordProcessor(deps: RecordProcessorDeps) {
  return async function processRecord(record: ConsumedRecord): Promise<ProcessResult> {
    let event;

    try {
      event = decodeRecord(deps.decoders, record);
    } catch (error) {
      if (error instanceof InvalidRecordError) {
        await deps.dlq.publish(record, error);
        return 'dlq';
      }

      throw error;
    }

    const handler = event && deps.handlers.get(event.name);

    if (!event || !handler) {
      return 'skipped';
    }

    try {
      await deps.db().begin(async (tx) => {
        await handler(event, { tx, record });
      });
    } catch (error) {
      // Bad event data (e.g. a user id that is not a UUID): retrying will never succeed.
      if (error instanceof InvalidRecordError) {
        await deps.dlq.publish(record, error);
        return 'dlq';
      }

      throw error;
    }

    return 'ok';
  };
}
