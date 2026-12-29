import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import {
  getPreferences,
  type PreferenceGrid,
  updatePreferences,
} from '../../src/features/preferences/preferences.js';
import { BUYER, SELLER } from '../fixtures/events.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

let pg: TestPostgres;

beforeAll(async () => {
  pg = await startPostgres();
});

afterAll(async () => {
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  await pg.sql`TRUNCATE notification_preferences, notification_settings`;
});

const cell = (grid: PreferenceGrid, category: string, channel: string) =>
  grid.preferences.find((item) => item.category === category && item.channel === channel);

async function savedRows(userId = SELLER) {
  return pg.sql`
    SELECT category, channel, enabled FROM notification_preferences
    WHERE user_id = ${userId} ORDER BY category, channel
  `;
}

async function savedSettings(userId = SELLER) {
  const [row] = await pg.sql`
    SELECT locale, time_zone AS "timeZone", quiet_hours_from AS "from", quiet_hours_to AS "to"
    FROM notification_settings WHERE user_id = ${userId}
  `;
  return row;
}

describe('preferences (real PostgreSQL)', () => {
  it('gives a new user the defaults', async () => {
    const grid = await getPreferences(pg.sql, SELLER);

    expect(grid.preferences).toHaveLength(15);
    expect(cell(grid, 'trading', 'email')).toMatchObject({ enabled: false, locked: false });
    expect(grid).toMatchObject({ locale: 'en', timeZone: 'Asia/Colombo', quietHoursFrom: '' });
  });

  it('saves a change that differs from the default and returns the new grid', async () => {
    const grid = await updatePreferences(pg.sql, SELLER, {
      preferences: [{ category: 'trading', channel: 'email', enabled: true }],
    });

    expect(cell(grid, 'trading', 'email')).toMatchObject({ enabled: true });
    expect(await savedRows()).toEqual([{ category: 'trading', channel: 'email', enabled: true }]);
  });

  it('deletes the row when a box goes back to its default', async () => {
    await updatePreferences(pg.sql, SELLER, {
      preferences: [{ category: 'trading', channel: 'email', enabled: true }],
    });
    await updatePreferences(pg.sql, SELLER, {
      preferences: [{ category: 'trading', channel: 'email', enabled: false }], // default
    });

    expect(await savedRows()).toEqual([]);
  });

  it('does not save a value that equals the default', async () => {
    await updatePreferences(pg.sql, SELLER, {
      preferences: [{ category: 'trading', channel: 'push', enabled: true }], // already on
    });

    expect(await savedRows()).toEqual([]);
  });

  it('ignores changes to security', async () => {
    const grid = await updatePreferences(pg.sql, SELLER, {
      preferences: [{ category: 'security', channel: 'email', enabled: false }],
    });

    expect(cell(grid, 'security', 'email')).toMatchObject({ enabled: true, locked: true });
    expect(await savedRows()).toEqual([]);
  });

  it('saves settings and returns quiet hours as HH:MM', async () => {
    const grid = await updatePreferences(pg.sql, SELLER, {
      preferences: [],
      timeZone: 'asia/colombo',
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });

    expect(grid).toMatchObject({
      timeZone: 'Asia/Colombo',
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });
    expect(await savedSettings()).toEqual({
      locale: 'en',
      timeZone: 'Asia/Colombo',
      from: '22:00:00',
      to: '07:00:00',
    });
  });

  it('changes only the settings that were sent', async () => {
    await updatePreferences(pg.sql, SELLER, {
      preferences: [],
      locale: 'en-GB',
      timeZone: 'America/New_York',
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });

    const grid = await updatePreferences(pg.sql, SELLER, {
      preferences: [],
      timeZone: 'Europe/London',
    });

    expect(grid).toMatchObject({
      locale: 'en-GB',
      timeZone: 'Europe/London',
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });
  });

  it('clears quiet hours with empty values', async () => {
    await updatePreferences(pg.sql, SELLER, {
      preferences: [],
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });
    const grid = await updatePreferences(pg.sql, SELLER, {
      preferences: [],
      quietHoursFrom: '',
      quietHoursTo: '',
    });

    expect(grid).toMatchObject({ quietHoursFrom: '', quietHoursTo: '' });
    expect(await savedSettings()).toMatchObject({ from: null, to: null });
  });

  it('keeps users apart', async () => {
    await updatePreferences(pg.sql, SELLER, {
      preferences: [{ category: 'trading', channel: 'email', enabled: true }],
      timeZone: 'Europe/London',
    });

    const other = await getPreferences(pg.sql, BUYER);

    expect(cell(other, 'trading', 'email')).toMatchObject({ enabled: false });
    expect(other.timeZone).toBe('Asia/Colombo');
  });

  it('saves nothing when part of the input is bad', async () => {
    await expect(
      updatePreferences(pg.sql, SELLER, {
        preferences: [{ category: 'trading', channel: 'email', enabled: true }],
        timeZone: 'Mars/Base',
      }),
    ).rejects.toThrow(ZodError);

    expect(await savedRows()).toEqual([]);
    expect(await savedSettings()).toBeUndefined();
  });

  it('saves all or nothing in one transaction', async () => {
    await pg.sql`ALTER TABLE notification_settings ADD CONSTRAINT fail_test CHECK (locale <> 'fr')`;

    try {
      await expect(
        updatePreferences(pg.sql, SELLER, {
          preferences: [{ category: 'trading', channel: 'email', enabled: true }],
          locale: 'fr', // valid, but the test constraint makes the settings save fail
        }),
      ).rejects.toThrow('fail_test');

      expect(await savedRows()).toEqual([]); // the preference row was rolled back too
    } finally {
      await pg.sql`ALTER TABLE notification_settings DROP CONSTRAINT fail_test`;
    }
  });
});
