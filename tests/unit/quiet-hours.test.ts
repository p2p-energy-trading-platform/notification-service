import { describe, expect, it } from 'vitest';

import { quietHoursEnd } from '../../src/delivery/quiet-hours.js';

const night = { quietHoursFrom: '22:00', quietHoursTo: '07:00', timeZone: 'Asia/Colombo' }; // Colombo = UTC+05:30

describe('quietHoursEnd', () => {
  it('returns undefined when the user has no quiet hours', () => {
    expect(quietHoursEnd(new Date('2027-01-01T18:00:00Z'), {})).toBeUndefined();
  });

  it('ends the next morning for a window over midnight', () => {
    // 23:30 Colombo -> ends 07:00 Colombo = 01:30 UTC
    expect(quietHoursEnd(new Date('2027-01-01T18:00:00Z'), night)).toEqual(
      new Date('2027-01-02T01:30:00Z'),
    );
  });

  it('ends the same morning after midnight', () => {
    // 02:15 Colombo -> ends 07:00 Colombo
    expect(quietHoursEnd(new Date('2027-01-01T20:45:00Z'), night)).toEqual(
      new Date('2027-01-02T01:30:00Z'),
    );
  });

  it('returns undefined outside the window', () => {
    expect(quietHoursEnd(new Date('2027-01-01T06:30:00Z'), night)).toBeUndefined(); // 12:00 Colombo
    expect(quietHoursEnd(new Date('2027-01-02T01:30:00Z'), night)).toBeUndefined(); // 07:00 exactly
  });

  it('starts at the from time', () => {
    // 22:00 Colombo = 16:30 UTC
    expect(quietHoursEnd(new Date('2027-01-01T16:30:00Z'), night)).toEqual(
      new Date('2027-01-02T01:30:00Z'),
    );
  });

  it('handles a daytime window', () => {
    const day = { quietHoursFrom: '13:00', quietHoursTo: '14:00', timeZone: 'UTC' };
    expect(quietHoursEnd(new Date('2027-01-01T13:20:30Z'), day)).toEqual(
      new Date('2027-01-01T14:00:00Z'),
    );
    expect(quietHoursEnd(new Date('2027-01-01T12:59:00Z'), day)).toBeUndefined();
  });

  it('uses the user time zone', () => {
    const newYork = { ...night, timeZone: 'America/New_York' }; // UTC-05:00 in January
    // 18:00 UTC = 13:00 New York: not quiet there, but 23:30 in Colombo
    expect(quietHoursEnd(new Date('2027-01-01T18:00:00Z'), newYork)).toBeUndefined();
    // 04:00 UTC = 23:00 New York -> ends 07:00 New York = 12:00 UTC
    expect(quietHoursEnd(new Date('2027-01-02T04:00:00Z'), newYork)).toEqual(
      new Date('2027-01-02T12:00:00Z'),
    );
  });

  it('falls back to Asia/Colombo when no time zone is saved', () => {
    const { timeZone: _, ...noZone } = night;
    expect(quietHoursEnd(new Date('2027-01-01T18:00:00Z'), noZone)).toEqual(
      new Date('2027-01-02T01:30:00Z'),
    );
  });

  it('ignores a window where from equals to', () => {
    const same = { ...night, quietHoursTo: '22:00' };
    expect(quietHoursEnd(new Date('2027-01-01T16:30:00Z'), same)).toBeUndefined();
  });
});
