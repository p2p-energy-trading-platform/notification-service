import { z } from 'zod';

import { createNotifications } from '../../features/notifications/create.js';
import { intentsForEvent, NOTIFYING_EVENTS } from '../../features/notifications/intents.js';
import type { SettingsLoader } from '../../features/notifications/recipient.js';
import { InvalidRecordError } from '../errors.js';
import type { EventHandler, HandlerRegistry } from './types.js';

const notifyHandler =
  (loadSettings?: SettingsLoader): EventHandler =>
  async (event, { tx }) => {
    try {
      await createNotifications(tx, intentsForEvent(event), loadSettings);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new InvalidRecordError(`Invalid notification data: ${z.prettifyError(error)}`);
      }

      throw error;
    }
  };

export function createHandlers(loadSettings?: SettingsLoader): HandlerRegistry {
  const handler = notifyHandler(loadSettings);
  return new Map(NOTIFYING_EVENTS.map((name) => [name, handler]));
}
