import type postgres from 'postgres';
import { z } from 'zod';

import type { DbClient } from '../../infrastructure/database/client.js';
import type { PreferenceCache } from './cache.js';
import { DEFAULT_LOCALE, DEFAULT_TIME_ZONE } from '../../templates/format.js';
import {
  CATEGORIES,
  CHANNELS,
  DEFAULT_CHANNELS,
  MANDATORY_CATEGORIES,
  type Category,
  type Channel,
  type PreferenceOverride,
} from './defaults.js';

export interface PreferenceItem {
  category: Category;
  channel: Channel;
  enabled: boolean;
  locked: boolean; // true = always on, the app shows it greyed out
}

export interface PreferenceSettings {
  locale: string;
  timeZone: string;
  quietHoursFrom: string;
  quietHoursTo: string;
}

export interface PreferenceGrid extends PreferenceSettings {
  preferences: PreferenceItem[];
}

export const DEFAULT_SETTINGS: PreferenceSettings = {
  locale: DEFAULT_LOCALE,
  timeZone: DEFAULT_TIME_ZONE,
  quietHoursFrom: '',
  quietHoursTo: '',
};

export function buildPreferenceGrid(
  overrides: readonly PreferenceOverride[],
  settings: Partial<PreferenceSettings> = {},
): PreferenceGrid {
  const preferences = CATEGORIES.flatMap((category) =>
    CHANNELS.map((channel): PreferenceItem => {
      const locked = MANDATORY_CATEGORIES.has(category);
      const override = overrides.find(
        (item) => item.category === category && item.channel === channel,
      );

      return {
        category,
        channel,
        enabled: locked || (override?.enabled ?? DEFAULT_CHANNELS[category][channel]),
        locked,
      };
    }),
  );

  return { ...DEFAULT_SETTINGS, ...settings, preferences };
}

function canonicalTimeZone(value: string): string | undefined {
  if (/^[+-]/.test(value)) return undefined; // offsets like '+05:30' break with summer time
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

function canonicalLocale(value: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(value)[0]; // 'EN-us' -> 'en-US'
  } catch {
    return undefined;
  }
}

const timeOfDay = z
  .string()
  .trim()
  .regex(/^(?:([01]\d|2[0-3]):[0-5]\d)?$/, 'must be HH:MM, e.g. 22:00, or empty for none');

const preferenceChange = z.object({
  category: z.enum(CATEGORIES),
  channel: z.enum(CHANNELS),
  enabled: z.boolean(),
});

export const updatePreferencesSchema = z
  .object({
    preferences: z.array(preferenceChange).max(CATEGORIES.length * CHANNELS.length),
    locale: z
      .string()
      .trim()
      .max(35)
      .transform((value, ctx) => {
        const locale = canonicalLocale(value);
        if (!locale) ctx.addIssue({ code: 'custom', message: 'must be a language tag, e.g. en' });
        return locale ?? value;
      })
      .optional(),
    timeZone: z
      .string()
      .trim()
      .max(64)
      .transform((value, ctx) => {
        const timeZone = canonicalTimeZone(value);
        if (!timeZone) {
          ctx.addIssue({ code: 'custom', message: 'must be a time zone name, e.g. Asia/Colombo' });
        }
        return timeZone ?? value;
      })
      .optional(),
    quietHoursFrom: timeOfDay.optional(),
    quietHoursTo: timeOfDay.optional(),
  })
  .superRefine((input, ctx) => {
    const seen = new Set<string>();
    for (const [index, item] of input.preferences.entries()) {
      const key = `${item.category}:${item.channel}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['preferences', index],
          message: `${key} is sent twice`,
        });
      }
      seen.add(key);
    }

    const { quietHoursFrom: from, quietHoursTo: to } = input;
    if ((from === undefined) !== (to === undefined) || (from === '') !== (to === '')) {
      ctx.addIssue({
        code: 'custom',
        path: ['quietHoursTo'],
        message: 'quiet hours need both from and to, or both empty',
      });
    } else if (from && from === to) {
      ctx.addIssue({
        code: 'custom',
        path: ['quietHoursTo'],
        message: 'quiet hours must not start and end at the same time',
      });
    }
  })
  .transform((input) => ({
    ...input,
    preferences: input.preferences.filter((item) => !MANDATORY_CATEGORIES.has(item.category)), // locked: ignored, not an error
  }));

export type UpdatePreferencesInput = z.input<typeof updatePreferencesSchema>;
export type PreferenceUpdate = z.output<typeof updatePreferencesSchema>;

type Sql = postgres.Sql | postgres.TransactionSql;

export async function getPreferences(sql: Sql, userId: string): Promise<PreferenceGrid> {
  const overrides = await sql<PreferenceOverride[]>`
    SELECT category, channel, enabled
    FROM notification_preferences
    WHERE user_id = ${userId}
  `;

  const [settings] = await sql<PreferenceSettings[]>`
    SELECT locale, time_zone AS "timeZone",
           coalesce(to_char(quiet_hours_from, 'HH24:MI'), '') AS "quietHoursFrom", -- '22:00:00' -> '22:00'
           coalesce(to_char(quiet_hours_to, 'HH24:MI'), '') AS "quietHoursTo"
    FROM notification_settings
    WHERE user_id = ${userId}
  `;

  return buildPreferenceGrid(overrides, settings);
}

export async function updatePreferences(
  sql: DbClient,
  userId: string,
  input: UpdatePreferencesInput,
  cache?: Pick<PreferenceCache, 'clear'>,
): Promise<PreferenceGrid> {
  const update = updatePreferencesSchema.parse(input);

  const grid = await sql.begin(async (tx) => {
    for (const { category, channel, enabled } of update.preferences) {
      if (enabled === DEFAULT_CHANNELS[category][channel]) {
        await tx`
          DELETE FROM notification_preferences
          WHERE user_id = ${userId} AND category = ${category} AND channel = ${channel}
        `;
      } else {
        await tx`
          INSERT INTO notification_preferences (user_id, category, channel, enabled)
          VALUES (${userId}, ${category}, ${channel}, ${enabled})
          ON CONFLICT (user_id, category, channel) DO UPDATE SET enabled = EXCLUDED.enabled
        `;
      }
    }

    const settings = {
      ...(update.locale !== undefined && { locale: update.locale }),
      ...(update.timeZone !== undefined && { time_zone: update.timeZone }),
      ...(update.quietHoursFrom !== undefined && {
        quiet_hours_from: update.quietHoursFrom || null,
        quiet_hours_to: update.quietHoursTo || null,
      }),
    };
    if (Object.keys(settings).length > 0) {
      await tx`
        INSERT INTO notification_settings ${tx({ user_id: userId, ...settings })}
        ON CONFLICT (user_id) DO UPDATE SET ${tx(settings)}
      `;
    }

    return getPreferences(tx, userId);
  });

  await cache?.clear(userId); // after commit, so nobody caches the old values again
  return grid;
}
