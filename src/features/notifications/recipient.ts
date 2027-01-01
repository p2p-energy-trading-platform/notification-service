import type postgres from 'postgres';

import type { PreferenceOverride } from '../preferences/defaults.js';

export interface RecipientSettings {
  overrides: PreferenceOverride[];
  locale?: string;
  timeZone?: string;
  quietHoursFrom?: string; // '22:00'
  quietHoursTo?: string; // '07:00'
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

  const [row] = await sql<
    {
      locale: string;
      timeZone: string;
      quietHoursFrom: string | null;
      quietHoursTo: string | null;
    }[]
  >`
    SELECT locale, time_zone AS "timeZone",
           to_char(quiet_hours_from, 'HH24:MI') AS "quietHoursFrom",
           to_char(quiet_hours_to, 'HH24:MI') AS "quietHoursTo"
    FROM notification_settings
    WHERE user_id = ${userId}
  `;

  if (!row) return { overrides: [...overrides] };

  const { quietHoursFrom, quietHoursTo, ...settings } = row;
  return {
    overrides: [...overrides],
    ...settings,
    ...(quietHoursFrom && quietHoursTo && { quietHoursFrom, quietHoursTo }),
  };
};
