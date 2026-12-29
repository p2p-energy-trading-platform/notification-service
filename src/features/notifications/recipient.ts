import type postgres from 'postgres';

import type { PreferenceOverride } from '../preferences/defaults.js';

export interface RecipientSettings {
  overrides: PreferenceOverride[];
  locale?: string;
  timeZone?: string;
}

export type SettingsLoader = (
  sql: postgres.Sql | postgres.TransactionSql,
  userId: string,
) => Promise<RecipientSettings>;

export const loadRecipientSettings: SettingsLoader = async (sql, userId) => {
  const overrides = await sql<PreferenceOverride[]>`
    SELECT category, channel, enabled
    FROM notification_preferences
    WHERE user_id = ${userId}
  `;

  const [settings] = await sql<{ locale: string; timeZone: string }[]>`
    SELECT locale, time_zone AS "timeZone"
    FROM notification_settings
    WHERE user_id = ${userId}
  `;

  return { overrides: [...overrides], ...settings };
};
