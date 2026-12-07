import { z } from 'zod';

import { InvalidCursorError } from './errors.js';

// Position of the last item on a page. occurredAt keeps PostgreSQL's microseconds,
// so no item is skipped or repeated between pages.
export interface InboxCursor {
  occurredAt: string; // "2026-12-07T08:30:00.123456Z"
  id: string;
}

const cursorSchema = z.tuple([z.iso.datetime(), z.uuid()]);

export function encodeCursor(cursor: InboxCursor): string {
  return Buffer.from(JSON.stringify([cursor.occurredAt, cursor.id])).toString('base64url');
}

export function decodeCursor(value: string): InboxCursor {
  try {
    const [occurredAt, id] = cursorSchema.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString('utf8')),
    );
    return { occurredAt, id };
  } catch {
    throw new InvalidCursorError();
  }
}
