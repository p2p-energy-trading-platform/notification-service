export const DEFAULT_TIME_ZONE = 'Asia/Colombo';

const MINUTES_PER_DAY = 1_440;

export interface QuietHours {
  quietHoursFrom?: string; // '22:00'
  quietHoursTo?: string; // '07:00'
  timeZone?: string; // 'Asia/Colombo'
}

function toMinutes(time: string): number {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function localMinuteOfDay(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return part('hour') * 60 + part('minute');
}

// When the user's quiet hours end, or undefined when it is not quiet time now.
export function quietHoursEnd(now: Date, settings: QuietHours): Date | undefined {
  const { quietHoursFrom, quietHoursTo } = settings;
  if (!quietHoursFrom || !quietHoursTo) return undefined;

  const from = toMinutes(quietHoursFrom);
  const to = toMinutes(quietHoursTo);
  if (from === to) return undefined;

  let minute: number;
  try {
    minute = localMinuteOfDay(now, settings.timeZone ?? DEFAULT_TIME_ZONE);
  } catch {
    minute = localMinuteOfDay(now, DEFAULT_TIME_ZONE); // unknown zone in old data
  }

  const quiet = from < to ? minute >= from && minute < to : minute >= from || minute < to; // 22:00-07:00 crosses midnight
  if (!quiet) return undefined;

  const minutesLeft = (to - minute + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const startOfMinute = Math.floor(now.getTime() / 60_000) * 60_000;
  return new Date(startOfMinute + minutesLeft * 60_000);
}
