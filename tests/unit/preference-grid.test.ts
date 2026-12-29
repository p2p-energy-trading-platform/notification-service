import { describe, expect, it } from 'vitest';

import { CATEGORIES, CHANNELS, DEFAULT_CHANNELS } from '../../src/features/preferences/defaults.js';
import {
  buildPreferenceGrid,
  updatePreferencesSchema,
  type PreferenceGrid,
} from '../../src/features/preferences/preferences.js';

const cell = (grid: PreferenceGrid, category: string, channel: string) =>
  grid.preferences.find((item) => item.category === category && item.channel === channel);

const parse = (input: object) => updatePreferencesSchema.safeParse({ preferences: [], ...input });

describe('buildPreferenceGrid', () => {
  it('shows every category and channel with the defaults when nothing is saved', () => {
    const grid = buildPreferenceGrid([]);

    expect(grid.preferences).toHaveLength(CATEGORIES.length * CHANNELS.length);
    for (const item of grid.preferences) {
      expect(item.enabled).toBe(DEFAULT_CHANNELS[item.category][item.channel]);
    }
    expect(grid).toMatchObject({
      locale: 'en',
      timeZone: 'Asia/Colombo',
      quietHoursFrom: '',
      quietHoursTo: '',
    });
  });

  it('puts saved changes on top of the defaults', () => {
    const grid = buildPreferenceGrid([
      { category: 'trading', channel: 'email', enabled: true }, // default off
      { category: 'device_alerts', channel: 'push', enabled: false }, // default on
    ]);

    expect(cell(grid, 'trading', 'email')).toMatchObject({ enabled: true, locked: false });
    expect(cell(grid, 'device_alerts', 'push')).toMatchObject({ enabled: false });
    expect(cell(grid, 'trading', 'push')).toMatchObject({ enabled: true }); // untouched default
  });

  it('keeps security on and locked, even with an old saved change', () => {
    const grid = buildPreferenceGrid([{ category: 'security', channel: 'email', enabled: false }]);

    for (const channel of CHANNELS) {
      expect(cell(grid, 'security', channel)).toMatchObject({ enabled: true, locked: true });
    }
    expect(grid.preferences.filter((item) => item.locked)).toHaveLength(CHANNELS.length);
  });

  it('uses saved settings', () => {
    const grid = buildPreferenceGrid([], {
      locale: 'en-GB',
      timeZone: 'America/New_York',
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });

    expect(grid).toMatchObject({
      locale: 'en-GB',
      timeZone: 'America/New_York',
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });
  });
});

describe('updatePreferencesSchema', () => {
  it('accepts a normal update and cleans up the names', () => {
    const result = parse({
      preferences: [{ category: 'trading', channel: 'email', enabled: true }],
      locale: 'EN-us',
      timeZone: 'asia/colombo',
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      preferences: [{ category: 'trading', channel: 'email', enabled: true }],
      locale: 'en-US',
      timeZone: 'Asia/Colombo',
      quietHoursFrom: '22:00',
      quietHoursTo: '07:00',
    });
  });

  it('accepts an empty update', () => {
    expect(parse({}).data).toEqual({ preferences: [] });
  });

  it('drops changes to locked categories instead of failing', () => {
    const result = parse({
      preferences: [
        { category: 'security', channel: 'email', enabled: false },
        { category: 'trading', channel: 'push', enabled: false },
      ],
    });

    expect(result.data?.preferences).toEqual([
      { category: 'trading', channel: 'push', enabled: false },
    ]);
  });

  it('clears quiet hours when both are empty', () => {
    expect(parse({ quietHoursFrom: '', quietHoursTo: '' }).data).toMatchObject({
      quietHoursFrom: '',
      quietHoursTo: '',
    });
  });

  it.each([
    [
      'an unknown category',
      { preferences: [{ category: 'games', channel: 'push', enabled: true }] },
    ],
    [
      'an unknown channel',
      { preferences: [{ category: 'trading', channel: 'sms', enabled: true }] },
    ],
    ['a missing enabled', { preferences: [{ category: 'trading', channel: 'push' }] }],
    [
      'the same box twice',
      {
        preferences: [
          { category: 'trading', channel: 'email', enabled: true },
          { category: 'trading', channel: 'email', enabled: false },
        ],
      },
    ],
    ['a made-up time zone', { timeZone: 'Mars/Base' }],
    ['an offset instead of a zone name', { timeZone: '+05:30' }],
    ['a bad locale', { locale: 'en_US' }],
    ['a bad time', { quietHoursFrom: '25:00', quietHoursTo: '07:00' }],
    ['a time without minutes', { quietHoursFrom: '22', quietHoursTo: '07:00' }],
    ['only a start time', { quietHoursFrom: '22:00' }],
    ['one time empty', { quietHoursFrom: '22:00', quietHoursTo: '' }],
    ['the same start and end', { quietHoursFrom: '22:00', quietHoursTo: '22:00' }],
  ])('rejects %s', (_name, input) => {
    expect(parse(input).success).toBe(false);
  });
});
