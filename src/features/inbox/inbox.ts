import type { DbClient } from '../../infrastructure/database/client.js';
import type { InboxCursor } from './cursor.js';
import { NotificationNotFoundError } from './errors.js';

export interface InboxNotification {
  id: string;
  type: string;
  category: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  actionUrl: string | null;
  occurredAt: Date;
  readAt: Date | null;
}

export interface ListOptions {
  limit: number;
  cursor?: InboxCursor | undefined;
  unreadOnly: boolean;
  category?: string | undefined;
}

export interface InboxPage {
  notifications: InboxNotification[];
  nextCursor?: InboxCursor;
}

// Newest first. Archived items are hidden.
export async function listNotifications(
  sql: DbClient,
  userId: string,
  options: ListOptions,
): Promise<InboxPage> {
  const { cursor, category } = options;

  const rows = await sql<(InboxNotification & { cursorAt: string })[]>`
    SELECT id, type, category, title, body, data,
           action_url AS "actionUrl",
           occurred_at AS "occurredAt",
           read_at AS "readAt",
           to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
    FROM notifications
    WHERE user_id = ${userId}
      AND archived_at IS NULL
      ${options.unreadOnly ? sql`AND read_at IS NULL` : sql``}
      ${category ? sql`AND category = ${category}` : sql``}
      ${cursor ? sql`AND (occurred_at, id) < (${cursor.occurredAt}::timestamptz, ${cursor.id}::uuid)` : sql``}
    ORDER BY occurred_at DESC, id DESC
    LIMIT ${options.limit + 1}
  `;

  const page = rows.slice(0, options.limit);
  const last = page.at(-1);
  const notifications = page.map(({ cursorAt: _cursorAt, ...notification }) => notification);

  return rows.length > options.limit && last
    ? { notifications, nextCursor: { occurredAt: last.cursorAt, id: last.id } }
    : { notifications };
}

export async function getNotification(
  sql: DbClient,
  userId: string,
  id: string,
): Promise<InboxNotification | undefined> {
  const [notification] = await sql<InboxNotification[]>`
    SELECT id, type, category, title, body, data,
           action_url AS "actionUrl",
           occurred_at AS "occurredAt",
           read_at AS "readAt"
    FROM notifications
    WHERE id = ${id}
      AND user_id = ${userId}
      AND archived_at IS NULL
  `;

  return notification;
}

export async function countUnread(sql: DbClient, userId: string): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count
    FROM notifications
    WHERE user_id = ${userId}
      AND read_at IS NULL
      AND archived_at IS NULL
  `;

  return row?.count ?? 0;
}

// All or nothing: if any id is not the user's, nothing is changed.
// Returns the ids that were unread before.
export async function markAsRead(sql: DbClient, userId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) {
    return [];
  }

  return sql.begin(async (tx) => {
    const [owned] = await tx<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM notifications
      WHERE user_id = ${userId}
        AND id IN ${tx(ids)}
    `;

    if (owned?.count !== ids.length) {
      throw new NotificationNotFoundError();
    }

    const changed = await tx<{ id: string }[]>`
      UPDATE notifications
      SET read_at = now()
      WHERE user_id = ${userId}
        AND id IN ${tx(ids)}
        AND read_at IS NULL
      RETURNING id
    `;

    return changed.map((row) => row.id);
  });
}

// Only items up to upTo, so ones that arrived after the user looked stay unread.
// Returns how many were marked.
export async function markAllAsRead(sql: DbClient, userId: string, upTo: Date): Promise<number> {
  const result = await sql`
    UPDATE notifications
    SET read_at = now()
    WHERE user_id = ${userId}
      AND read_at IS NULL
      AND archived_at IS NULL
      AND occurred_at <= ${upTo}
  `;

  return result.count;
}

// Hides the item. The row is kept.
export async function archiveNotification(sql: DbClient, userId: string, id: string) {
  const rows = await sql`
    UPDATE notifications
    SET archived_at = COALESCE(archived_at, now())
    WHERE id = ${id}
      AND user_id = ${userId}
    RETURNING id
  `;

  if (rows.length === 0) {
    throw new NotificationNotFoundError();
  }
}
