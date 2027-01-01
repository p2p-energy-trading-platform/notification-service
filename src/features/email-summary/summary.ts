import type { DbClient } from '../../infrastructure/database/client.js';

export interface WaitingSummary {
  notificationIds: string[];
  sendAt: Date;
}

interface HoldInput {
  userId: string;
  deliveryId: string;
  notificationId: string;
  sendAt: Date; // when the limit resets
}

export async function holdForSummary(
  sql: DbClient,
  input: HoldInput,
): Promise<{ sendsSummary: boolean; sendAt: Date }> {
  const [row] = await sql<{ deliveryId: string; sendAt: Date }[]>`
    INSERT INTO email_summaries AS s (user_id, delivery_id, notification_ids, send_at)
    VALUES (${input.userId}, ${input.deliveryId}, ARRAY[${input.notificationId}]::uuid[], ${input.sendAt})
    ON CONFLICT (user_id) DO UPDATE SET
      delivery_id = CASE WHEN s.send_at < now() - interval '1 hour'
                         THEN EXCLUDED.delivery_id ELSE s.delivery_id END,
      notification_ids = CASE WHEN s.send_at < now() - interval '1 hour'
                              THEN EXCLUDED.notification_ids
                              ELSE s.notification_ids || EXCLUDED.notification_ids END,
      send_at = CASE WHEN s.send_at < now() - interval '1 hour'
                     THEN EXCLUDED.send_at ELSE greatest(s.send_at, EXCLUDED.send_at) END -- day full too: wait longer
    RETURNING delivery_id AS "deliveryId", send_at AS "sendAt"
  `;

  return { sendsSummary: row!.deliveryId === input.deliveryId, sendAt: row!.sendAt };
}

export async function findSummary(
  sql: DbClient,
  userId: string,
  deliveryId: string,
): Promise<WaitingSummary | undefined> {
  const [row] = await sql<WaitingSummary[]>`
    SELECT notification_ids AS "notificationIds", send_at AS "sendAt"
    FROM email_summaries
    WHERE user_id = ${userId} AND delivery_id = ${deliveryId}
  `;

  return row;
}

export async function finishSummary(sql: DbClient, userId: string, deliveryId: string) {
  await sql`DELETE FROM email_summaries WHERE user_id = ${userId} AND delivery_id = ${deliveryId}`;
}
