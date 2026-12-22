import { createHash } from 'node:crypto';

import type { DbClient } from '../../infrastructure/database/client.js';

export function hashEmail(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex'); // " User@x.com" -> hash of "user@x.com"
}

export async function isEmailSuppressed(sql: DbClient, email: string): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM email_suppressions WHERE email_hash = ${hashEmail(email)}
  `;

  return rows.length > 0;
}
