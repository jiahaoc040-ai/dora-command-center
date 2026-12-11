/**
 * Bank holidays of the reporting financial entity's Member State, for the
 * weekend / bank holiday rule of Delegated Regulation (EU) 2025/301 Art. 5(4)
 * (docs/delegated-2025-301.pdf). Computed, no external API; pure, so the
 * panel bundle uses the same calendar as the backend.
 *
 * Germany only: the statutory public holidays (gesetzliche Feiertage) that
 * apply in the whole country, plus those of the configured federal state
 * (ENTITY_HOLIDAY_REGION, ISO 3166-2, default DE-HE: Hesse, where Frankfurt
 * is). Holidays that apply only in some municipalities of a state (Fronleichnam
 * in parts of Saxony and Thuringia, Mariä Himmelfahrt in parts of Bavaria,
 * Augsburger Friedensfest) are not included.
 */

/** Forge variables. */
export const HOLIDAY_COUNTRY_ENV = 'ENTITY_COUNTRY';
export const HOLIDAY_REGION_ENV = 'ENTITY_HOLIDAY_REGION';
export const DEFAULT_HOLIDAY_COUNTRY = 'DE';
export const DEFAULT_HOLIDAY_REGION = 'DE-HE';

/** The 16 German federal states (ISO 3166-2:DE). */
export const GERMAN_REGIONS = [
  'DE-BW', 'DE-BY', 'DE-BE', 'DE-BB', 'DE-HB', 'DE-HH', 'DE-HE', 'DE-MV',
  'DE-NI', 'DE-NW', 'DE-RP', 'DE-SL', 'DE-SN', 'DE-ST', 'DE-SH', 'DE-TH',
] as const;
export type GermanRegion = (typeof GERMAN_REGIONS)[number];

export interface Holiday {
  /** YYYY-MM-DD (calendar date in the Member State). */
  date: string;
  name: string;
}

const ymd = (year: number, month: number, day: number): string => {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.toISOString().slice(0, 10);
};

/** Easter Sunday (Gregorian calendar), anonymous Gregorian algorithm (Meeus/Jones/Butcher). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymd(year, month, day);
}

const plusDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Buß- und Bettag: the Wednesday before 23 November. */
function repentanceDay(year: number): string {
  const nov22 = new Date(Date.UTC(year, 10, 22));
  return plusDays(ymd(year, 11, 22), -((nov22.getUTCDay() - 3 + 7) % 7));
}

/** State holidays: which states, and from which year the state law applies. */
const STATE_HOLIDAYS: ReadonlyArray<{
  name: string;
  date: (year: number, easter: string) => string;
  regions: ReadonlyArray<GermanRegion>;
  since?: number;
}> = [
  { name: 'Heilige Drei Könige', date: (y) => ymd(y, 1, 6), regions: ['DE-BW', 'DE-BY', 'DE-ST'] },
  { name: 'Internationaler Frauentag', date: (y) => ymd(y, 3, 8), regions: ['DE-BE'], since: 2019 },
  { name: 'Internationaler Frauentag', date: (y) => ymd(y, 3, 8), regions: ['DE-MV'], since: 2023 },
  { name: 'Fronleichnam', date: (_, e) => plusDays(e, 60), regions: ['DE-BW', 'DE-BY', 'DE-HE', 'DE-NW', 'DE-RP', 'DE-SL'] },
  { name: 'Mariä Himmelfahrt', date: (y) => ymd(y, 8, 15), regions: ['DE-SL'] },
  { name: 'Weltkindertag', date: (y) => ymd(y, 9, 20), regions: ['DE-TH'], since: 2019 },
  { name: 'Reformationstag', date: (y) => ymd(y, 10, 31), regions: ['DE-BB', 'DE-MV', 'DE-SN', 'DE-ST', 'DE-TH'] },
  { name: 'Reformationstag', date: (y) => ymd(y, 10, 31), regions: ['DE-HB', 'DE-HH', 'DE-NI', 'DE-SH'], since: 2018 },
  { name: 'Allerheiligen', date: (y) => ymd(y, 11, 1), regions: ['DE-BW', 'DE-BY', 'DE-NW', 'DE-RP', 'DE-SL'] },
  { name: 'Buß- und Bettag', date: (y) => repentanceDay(y), regions: ['DE-SN'] },
];

/** Public holidays in Germany in `year`: nationwide, plus those of `region` (null: nationwide only); sorted by date. */
export function germanHolidays(year: number, region: GermanRegion | null): Holiday[] {
  const easter = easterSunday(year);
  const nationwide: Holiday[] = [
    { date: ymd(year, 1, 1), name: 'Neujahr' },
    { date: plusDays(easter, -2), name: 'Karfreitag' },
    { date: plusDays(easter, 1), name: 'Ostermontag' },
    { date: ymd(year, 5, 1), name: 'Tag der Arbeit' },
    { date: plusDays(easter, 39), name: 'Christi Himmelfahrt' },
    { date: plusDays(easter, 50), name: 'Pfingstmontag' },
    { date: ymd(year, 10, 3), name: 'Tag der Deutschen Einheit' },
    { date: ymd(year, 12, 25), name: '1. Weihnachtstag' },
    { date: ymd(year, 12, 26), name: '2. Weihnachtstag' },
  ];
  const state = STATE_HOLIDAYS.filter((h) => region !== null && h.regions.includes(region) && (h.since === undefined || year >= h.since)).map(
    (h) => ({ date: h.date(year, easter), name: h.name }),
  );
  return [...nationwide, ...state].sort((a, b) => a.date.localeCompare(b.date));
}

export interface HolidayCalendarConfig {
  /** ISO 3166-1 alpha-2 (ENTITY_COUNTRY). */
  country: string;
  /** ISO 3166-2 (ENTITY_HOLIDAY_REGION). */
  region: string;
}

export interface HolidayCalendar {
  /** Holiday name on a calendar date (YYYY-MM-DD), or null. */
  holidayName: (date: string) => string | null;
  /** Set when the configuration cannot be fully honoured (only weekends or only nationwide holidays count). */
  warning?: string;
}

/** Forge variables -> calendar configuration (upper-cased, defaults DE / DE-HE). */
export function resolveHolidayConfig(country: unknown, region: unknown): HolidayCalendarConfig {
  const clean = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() !== '' ? v.trim().toUpperCase() : fallback);
  return { country: clean(country, DEFAULT_HOLIDAY_COUNTRY), region: clean(region, DEFAULT_HOLIDAY_REGION) };
}

export function holidayCalendar(config: HolidayCalendarConfig): HolidayCalendar {
  if (config.country !== 'DE') {
    return {
      holidayName: () => null,
      warning: `No bank holiday calendar for ${config.country}: only weekends are taken into account.`,
    };
  }
  const known = (GERMAN_REGIONS as ReadonlyArray<string>).includes(config.region);
  const cache = new Map<number, Map<string, string>>();
  const byDate = (year: number) => {
    let m = cache.get(year);
    if (!m) {
      const list = germanHolidays(year, known ? (config.region as GermanRegion) : null);
      m = new Map(list.map((h) => [h.date, h.name]));
      cache.set(year, m);
    }
    return m;
  };
  return {
    holidayName: (date) => byDate(Number(date.slice(0, 4))).get(date) ?? null,
    ...(known
      ? {}
      : { warning: `Unknown German region ${config.region}: only nationwide holidays are taken into account.` }),
  };
}
