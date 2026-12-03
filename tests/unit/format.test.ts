import { describe, expect, it } from 'vitest';

import { createFormatter, DEFAULT_LOCALE, DEFAULT_TIME_ZONE } from '../../src/templates/format.js';

describe('createFormatter', () => {
  const f = createFormatter();

  it('defaults to English and the platform time zone', () => {
    expect(DEFAULT_LOCALE).toBe('en');
    expect(DEFAULT_TIME_ZONE).toBe('Asia/Colombo');
  });

  it.each([
    [5_000, '5 kWh'],
    [2_500, '2.5 kWh'],
    [1_234_567, '1,234.57 kWh'],
    [0, '0 kWh'],
  ])('formats %i Wh as %s', (wh, text) => {
    expect(f.energy(wh)).toBe(text);
  });

  it('formats micro-AED as AED with 2 decimals', () => {
    expect(f.money(1_250_000)).toBe('AED 1.25');
  });

  it('formats price per kWh with up to 4 decimals', () => {
    expect(f.pricePerKwh(250_000)).toBe('AED 0.25/kWh');
    expect(f.pricePerKwh(253_400)).toBe('AED 0.2534/kWh');
  });

  it.each([
    [4_000, 10_000, '40%'],
    [9_999, 10_000, '99%'],
    [10_000, 10_000, '100%'],
    [0, 10_000, '0%'],
    [5, 0, '0%'],
  ])('formats %i of %i as %s', (part, total, text) => {
    expect(f.percent(part, total)).toBe(text);
  });

  it('formats dates in the user time zone', () => {
    const instant = '2026-12-01T18:30:00Z';

    expect(f.dateTime(instant)).toBe('Dec 2, 2026, 12:00 AM');
    expect(createFormatter({ timeZone: 'Asia/Dubai' }).dateTime(instant)).toBe(
      'Dec 1, 2026, 10:30 PM',
    );
  });

  it('formats numbers and money for the user locale', () => {
    const german = createFormatter({ locale: 'de-DE' });

    expect(german.energy(1_234_567)).toBe('1.234,57 kWh');
    expect(german.money(1_250_000)).toBe('1,25 AED');
  });

  it('falls back to the defaults when locale or time zone is empty', () => {
    expect(createFormatter({ locale: '', timeZone: '' }).energy(5_000)).toBe('5 kWh');
  });
});
