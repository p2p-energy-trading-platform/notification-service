export const DEFAULT_LOCALE = 'en';
export const DEFAULT_TIME_ZONE = 'Asia/Colombo';

const WH_PER_KWH = 1_000;
const MICRO_AED_PER_AED = 1_000_000;

export interface FormatOptions {
  locale?: string | undefined;
  timeZone?: string | undefined;
}

export interface Formatter {
  energy(wh: number): string;
  money(microAed: number): string;
  pricePerKwh(microAedPerKwh: number): string;
  percent(part: number, total: number): string;
  dateTime(value: Date | string): string;
}

// Intl inserts non-breaking spaces (e.g. "AED 1.25"); use plain spaces in stored and pushed text.
const plain = (text: string) => text.replaceAll(/[\u00A0\u202F]/g, ' ');

export function createFormatter(options: FormatOptions = {}): Formatter {
  const locale = options.locale || DEFAULT_LOCALE;
  const timeZone = options.timeZone || DEFAULT_TIME_ZONE;

  const energy = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const money = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'AED',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const price = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'AED',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  const dateTime = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  });

  return {
    energy: (wh) => plain(`${energy.format(wh / WH_PER_KWH)} kWh`),
    money: (microAed) => plain(money.format(microAed / MICRO_AED_PER_AED)),
    pricePerKwh: (microAedPerKwh) =>
      plain(`${price.format(microAedPerKwh / MICRO_AED_PER_AED)}/kWh`),
    // Rounded down, so an almost full order never shows 100%.
    percent: (part, total) =>
      plain(percent.format(total > 0 ? Math.floor((part / total) * 100) / 100 : 0)),
    dateTime: (value) => plain(dateTime.format(new Date(value))),
  };
}
