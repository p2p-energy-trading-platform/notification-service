import { z } from 'zod';

import { createNotifications } from '../../features/notifications/create.js';
import { intentsForEvent, NOTIFYING_EVENTS } from '../../features/notifications/intents.js';
import { InvalidRecordError } from '../errors.js';
import type { EventHandler, HandlerRegistry } from './types.js';

const notifyHandler: EventHandler = async (event, { tx }) => {
  try {
    await createNotifications(tx, intentsForEvent(event));
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new InvalidRecordError(`Invalid notification data: ${z.prettifyError(error)}`);
    }

    throw error;
  }
};

export function createHandlers(): HandlerRegistry {
  return new Map(NOTIFYING_EVENTS.map((name) => [name, notifyHandler]));
}
