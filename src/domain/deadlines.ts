/**
 * DORA major ICT incident reporting deadlines.
 *
 * Pure TypeScript, no Forge or DOM dependencies (Intl only for the entity's
 * local calendar date). Arithmetic is done on epoch milliseconds.
 *
 * Time limits, Delegated Regulation (EU) 2025/301 Art. 5 (docs/delegated-2025-301.pdf):
 *   initial      = min(classifiedMajorAt + 4h, awarenessAt + 24h)          Art. 5(1)(a)
 *                  classifiedMajorAt + 4h if classified more than 24h       Art. 5(2)
 *                  after awareness (exactly 24h counts as "within 24 hours")
 *   intermediate = (initialSubmittedAt ?? initial deadline) + 72h          Art. 5(1)(b)
 *   final        = latestIntermediateSubmittedAt + 1 calendar month       Art. 5(1)(c)
 *                  (projected from the intermediate deadline until one is submitted)
 *
 * Weekends and bank holidays, Art. 5(4): "Where the time limit ... falls on a
 * weekend day or a bank holiday in the Member State of the reporting financial
 * entity, the financial entity may submit ... by noon of the next working day."
 * Not for the initial notification and the intermediate report of credit
 * institutions, central counterparties, operators of trading venues and NIS2
 * essential or important entities (Art. 5(5)), nor of entities a competent
 * authority has so notified (Art. 5(6)); the final report always qualifies.
 * The regulation names no time zone: "falls on" and "noon" are read in the
 * entity's local time (ENTITY_TIMEZONE). A projected deadline is counted from
 * the extended deadline it is projected from.
 */
import { HOLIDAY_COUNTRY_ENV, HOLIDAY_REGION_ENV, holidayCalendar, resolveHolidayConfig, type HolidayCalendar, type HolidayCalendarConfig } from './holidays';
import { resolveTimeZone, TIME_ZONE_ENV } from './time';

const HOUR_MS = 60 * 60 * 1000;

export type DeadlineBasis = 'submitted' | 'projected';

export interface DeadlineInput {
  awarenessAt: Date;
  classifiedMajorAt: Date;
  initialSubmittedAt?: Date;
  latestIntermediateSubmittedAt?: Date;
}

export type DeadlineKind = 'initial' | 'intermediate' | 'final';

/**
 * Art. 5(1)(a): classification + 4h, capped at awareness + 24h.
 * Art. 5(2): classified as major more than 24h after awareness -> classification + 4h.
 */
export type InitialBoundBy = 'classification+4h' | 'awareness+24h' | 'late-classification+4h';

export const INITIAL_BOUND_TEXT: Readonly<Record<InitialBoundBy, string>> = {
  'classification+4h': 'Bound by classification + 4 hours (Art. 5(1)(a))',
  'awareness+24h': 'Bound by awareness + 24 hours (Art. 5(1)(a))',
  'late-classification+4h': 'Classified more than 24 hours after awareness: classification + 4 hours (Art. 5(2))',
};

/** A deadline that fell on a weekend day or a bank holiday (Art. 5(4)). */
export interface DeadlineAdjustment {
  /** The time limit of Art. 5(1). */
  original: Date;
  /** "Saturday", "Sunday" or "holiday: 2. Weihnachtstag". */
  reason: string;
  /** Noon of the next working day; null when Art. 5(4) does not apply (Art. 5(5) / 5(6)). */
  extendedTo: Date | null;
  article: 'Art. 5(4)' | 'Art. 5(5)' | 'Art. 5(6)';
  /** Why Art. 5(4) does not apply, e.g. "credit institution". */
  exclusion?: string;
}

export interface DeadlineResult {
  /** The deadline in force: extended to noon of the next working day where Art. 5(4) applies. */
  initialDeadline: Date;
  /** Which initial-report limit applies: one of the two of Art. 5(1)(a), or Art. 5(2). */
  initialBoundBy: InitialBoundBy;
  intermediateDeadline: Date;
  /** 'submitted' if counted from the actual initial submission, else from the initial deadline. */
  intermediateBasis: DeadlineBasis;
  finalDeadline: Date;
  /** 'submitted' if counted from the latest intermediate submission, else from the intermediate deadline. */
  finalBasis: DeadlineBasis;
  /** Deadlines that fell on a weekend day or bank holiday (absent when none did, or without a calendar). */
  adjustments: Partial<Record<DeadlineKind, DeadlineAdjustment>>;
}

function assertValid(name: string, d: Date | undefined): void {
  if (d === undefined) return;
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) {
    throw new RangeError(`${name} must be a valid Date`);
  }
}

export function addHours(d: Date, hours: number): Date {
  return new Date(d.getTime() + hours * HOUR_MS);
}

function daysInUtcMonth(year: number, monthIndex: number): number {
  // Day 0 of the next month is the last day of this month.
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/**
 * Adds calendar months in UTC, clamping to the last day of the target month.
 * 2026-01-31 + 1 month = 2026-02-28 (not March 3, which is what setUTCMonth gives).
 * The time of day is kept.
 */
export function addCalendarMonthsUtc(d: Date, months: number): Date {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const targetYear = y + Math.floor(m / 12);
  const targetMonth = ((m % 12) + 12) % 12;
  const day = Math.min(d.getUTCDate(), daysInUtcMonth(targetYear, targetMonth));
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      day,
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  );
}

export function computeDeadlines(input: DeadlineInput, calendar?: ReportingCalendar): DeadlineResult {
  assertValid('awarenessAt', input.awarenessAt);
  assertValid('classifiedMajorAt', input.classifiedMajorAt);
  assertValid('initialSubmittedAt', input.initialSubmittedAt);
  assertValid('latestIntermediateSubmittedAt', input.latestIntermediateSubmittedAt);

  const adjustments: Partial<Record<DeadlineKind, DeadlineAdjustment>> = {};
  /** The deadline in force for `kind`, recording the adjustment. */
  const inForce = (kind: DeadlineKind, limit: Date): Date => {
    const adj = calendar ? adjustDeadline(limit, kind, calendar) : null;
    if (!adj) return limit;
    adjustments[kind] = adj;
    return adj.extendedTo ?? limit;
  };

  const byClassification = addHours(input.classifiedMajorAt, 4);
  const byAwareness = addHours(input.awarenessAt, 24);
  // Art. 5(2): not classified within 24 hours of awareness (exactly 24h is still within).
  // Otherwise Art. 5(1)(a); ties go to classification+4h, the date is the same either way.
  const initialBoundBy: InitialBoundBy =
    input.classifiedMajorAt.getTime() > byAwareness.getTime()
      ? 'late-classification+4h'
      : byClassification.getTime() <= byAwareness.getTime()
        ? 'classification+4h'
        : 'awareness+24h';
  const initialDeadline = inForce('initial', initialBoundBy === 'awareness+24h' ? byAwareness : byClassification);

  const intermediateBasis: DeadlineBasis = input.initialSubmittedAt ? 'submitted' : 'projected';
  const intermediateDeadline = inForce('intermediate', addHours(input.initialSubmittedAt ?? initialDeadline, 72));

  const finalBasis: DeadlineBasis = input.latestIntermediateSubmittedAt ? 'submitted' : 'projected';
  const finalDeadline = inForce('final', addCalendarMonthsUtc(input.latestIntermediateSubmittedAt ?? intermediateDeadline, 1));

  return {
    initialDeadline,
    initialBoundBy,
    intermediateDeadline,
    intermediateBasis,
    finalDeadline,
    finalBasis,
    adjustments,
  };
}

// ---------------------------------------------------------------------------
// Weekends and bank holidays (Delegated Regulation (EU) 2025/301 Art. 5(4)-(6))
// ---------------------------------------------------------------------------

/** Whether Art. 5(4) applies to a report kind, and if not, under which paragraph. */
export type ExtensionRule = { applies: true } | { applies: false; article: 'Art. 5(5)' | 'Art. 5(6)'; exclusion: string };

export interface ReportingCalendar {
  /** IANA zone of the entity (ENTITY_TIMEZONE). */
  timeZone: string;
  holidays: HolidayCalendar;
  rules: Record<DeadlineKind, ExtensionRule>;
}

/** Entity types named in Art. 5(5) (ENTITY_TYPE values). */
export const ART_5_5_ENTITY_TYPES: Readonly<Record<string, string>> = {
  'credit-institution': 'credit institution',
  'central-counterparty': 'central counterparty',
  'trading-venue-operator': 'operator of a trading venue',
};

/** Forge variables for the other Art. 5(5) entities and Art. 5(6) decisions ("true" to set). */
export const NIS2_ENTITY_ENV = 'ENTITY_NIS2_ESSENTIAL_OR_IMPORTANT';
export const ART_5_6_ENV = 'ENTITY_ART5_6_DECISION';

/** Serializable configuration, built from forge variables by the backend and sent to the panel. */
export interface ReportingCalendarConfig extends HolidayCalendarConfig {
  timeZone: string;
  /** Identified as an essential or important entity under Art. 3 of Directive (EU) 2022/2555 (Art. 5(5)). */
  nis2EssentialOrImportant: boolean;
  /** A competent authority decided that Art. 5(4) does not apply to the entity (Art. 5(6)). */
  competentAuthorityDecision: boolean;
}

/**
 * Art. 5(4) applies to all three reports, except, under Art. 5(5) and 5(6),
 * to the initial notification and the intermediate report of the entities named there.
 */
export function extensionRules(
  entityType: string,
  config: Pick<ReportingCalendarConfig, 'nis2EssentialOrImportant' | 'competentAuthorityDecision'>,
): Record<DeadlineKind, ExtensionRule> {
  const named = ART_5_5_ENTITY_TYPES[entityType];
  const early: ExtensionRule = named
    ? { applies: false, article: 'Art. 5(5)', exclusion: named }
    : config.nis2EssentialOrImportant
      ? { applies: false, article: 'Art. 5(5)', exclusion: 'essential or important entity under Directive (EU) 2022/2555' }
      : config.competentAuthorityDecision
        ? { applies: false, article: 'Art. 5(6)', exclusion: 'competent authority decision' }
        : { applies: true };
  return { initial: early, intermediate: early, final: { applies: true } };
}

/** Forge variables -> configuration (ENTITY_COUNTRY, ENTITY_HOLIDAY_REGION, ENTITY_TIMEZONE and the two flags above). */
export function resolveReportingCalendarConfig(env: Readonly<Record<string, string | undefined>>): ReportingCalendarConfig {
  const flag = (v: string | undefined) => v?.trim().toLowerCase() === 'true';
  return {
    ...resolveHolidayConfig(env[HOLIDAY_COUNTRY_ENV], env[HOLIDAY_REGION_ENV]),
    timeZone: resolveTimeZone(env[TIME_ZONE_ENV]),
    nis2EssentialOrImportant: flag(env[NIS2_ENTITY_ENV]),
    competentAuthorityDecision: flag(env[ART_5_6_ENV]),
  };
}

export const reportingCalendar = (config: ReportingCalendarConfig, entityType: string): ReportingCalendar => ({
  timeZone: config.timeZone,
  holidays: holidayCalendar(config),
  rules: extensionRules(entityType, config),
});

interface LocalParts {
  date: string;
  hour: string;
  minute: string;
  zone: string;
}

function localParts(d: Date, timeZone: string): LocalParts {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, hour: p.hour, minute: p.minute, zone: p.timeZoneName };
}

/** Calendar date (YYYY-MM-DD) of an instant in a time zone. */
export const localDate = (d: Date, timeZone: string): string => localParts(d, timeZone).date;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Why a calendar date is not a working day ("holiday: …" before the weekday), or null. */
export function nonWorkingReason(date: string, holidays: HolidayCalendar): string | null {
  const holiday = holidays.holidayName(date);
  if (holiday) return `holiday: ${holiday}`;
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6 ? WEEKDAYS[day] : null;
}

const nextDate = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The first working day after `date`. */
export function nextWorkingDay(date: string, holidays: HolidayCalendar): string {
  let d = nextDate(date);
  while (nonWorkingReason(d, holidays)) d = nextDate(d);
  return d;
}

/** Offset of a time zone from UTC at an instant, in ms. */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, Number(x.value)]),
  );
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** 12:00 local time on a calendar date in a time zone. */
export function localNoon(date: string, timeZone: string): Date {
  const guess = Date.parse(`${date}T12:00:00Z`);
  let t = guess - zoneOffsetMs(guess, timeZone);
  t = guess - zoneOffsetMs(t, timeZone);
  return new Date(t);
}

/** The Art. 5(4) adjustment of a time limit, or null when it falls on a working day. */
export function adjustDeadline(limit: Date, kind: DeadlineKind, calendar: ReportingCalendar): DeadlineAdjustment | null {
  const date = localDate(limit, calendar.timeZone);
  const reason = nonWorkingReason(date, calendar.holidays);
  if (!reason) return null;
  const rule = calendar.rules[kind];
  if (!rule.applies) return { original: limit, reason, extendedTo: null, article: rule.article, exclusion: rule.exclusion };
  return {
    original: limit,
    reason,
    extendedTo: localNoon(nextWorkingDay(date, calendar.holidays), calendar.timeZone),
    article: 'Art. 5(4)',
  };
}

/**
 * "2026-12-26 (holiday: 2. Weihnachtstag) → 2026-12-28 12:00 CET (Art. 5(4))", or, where
 * Art. 5(4) does not apply, "2026-12-26 (holiday: 2. Weihnachtstag): not extended, Art. 5(5) (credit institution)".
 * Dates in the entity's time zone.
 */
export function formatAdjustment(a: DeadlineAdjustment, timeZone: string): string {
  const from = `${localDate(a.original, timeZone)} (${a.reason})`;
  if (!a.extendedTo) return `${from}: not extended, ${a.article} (${a.exclusion})`;
  const to = localParts(a.extendedTo, timeZone);
  return `${from} → ${to.date} ${to.hour}:${to.minute} ${to.zone} (${a.article})`;
}

/** Label of a deadline's basis: counted from an actual submission, or projected. */
export const basisLabel = (basis: DeadlineBasis): string => (basis === 'submitted' ? 'from submission' : 'projected');

/** Milliseconds left until `deadline` (negative once overdue). */
export function msRemaining(deadline: Date, now: Date): number {
  return deadline.getTime() - now.getTime();
}

/** "3h 05m left" / "overdue by 1h 02m". Minute precision. */
export function formatRemaining(ms: number): string {
  const overdue = ms < 0;
  const totalMin = Math.floor(Math.abs(ms) / 60000);
  const days = Math.floor(totalMin / (24 * 60));
  const hours = Math.floor((totalMin % (24 * 60)) / 60);
  const mins = totalMin % 60;
  const body = `${days > 0 ? `${days}d ` : ''}${hours}h ${String(mins).padStart(2, '0')}m`;
  return overdue ? `overdue by ${body}` : `${body} left`;
}

/**
 * State of one report deadline (Delegated Regulation (EU) 2025/301 Art 5(3)
 * on late submission): approved (on time or late), overdue (passed, not
 * approved), or pending.
 */
export type DeadlineState =
  | { kind: 'submitted'; submittedAt: Date; late: boolean }
  | { kind: 'approved'; approvedAt: Date; late: boolean }
  | { kind: 'overdue'; overdueMs: number }
  | { kind: 'pending'; remainingMs: number };

export function deadlineState(
  deadline: Date,
  now: Date,
  approvedAt?: Date | null,
  submittedAt?: Date | null,
): DeadlineState {
  if (submittedAt) return { kind: 'submitted', submittedAt, late: submittedAt.getTime() > deadline.getTime() };
  if (approvedAt) return { kind: 'approved', approvedAt, late: approvedAt.getTime() > deadline.getTime() };
  const ms = deadline.getTime() - now.getTime();
  return ms < 0 ? { kind: 'overdue', overdueMs: -ms } : { kind: 'pending', remainingMs: ms };
}

/** "Overdue by 2h 05m" / "Overdue by 1d 3h 00m" */
export function formatOverdue(overdueMs: number): string {
  return `Overdue by ${formatRemaining(Math.abs(overdueMs)).replace(/ left$/, '')}`;
}

/** A DeadlineAdjustment as JSON for the Rovo action and the MCP tools, with its display text. */
export interface DeadlineAdjustmentJson {
  original: string;
  reason: string;
  extendedTo: string | null;
  article: DeadlineAdjustment['article'];
  exclusion?: string;
  text: string;
}

export interface DeadlinesJson {
  /** Deadlines in force (ISO 8601 UTC), extended where Art. 5(4) applies. */
  initial: string;
  initialBoundBy: DeadlineResult['initialBoundBy'];
  /** Which rule set the initial deadline, as the panel shows it. */
  initialBoundText: string;
  intermediate: string;
  intermediateBasis: DeadlineBasis;
  final: string;
  finalBasis: DeadlineBasis;
  /** Deadlines that fell on a weekend day or bank holiday. */
  adjustments: Partial<Record<DeadlineKind, DeadlineAdjustmentJson>>;
}

export function deadlinesJson(d: DeadlineResult, timeZone: string): DeadlinesJson {
  const adjustments: Partial<Record<DeadlineKind, DeadlineAdjustmentJson>> = {};
  for (const [kind, a] of Object.entries(d.adjustments) as Array<[DeadlineKind, DeadlineAdjustment]>) {
    adjustments[kind] = {
      original: a.original.toISOString(),
      reason: a.reason,
      extendedTo: a.extendedTo?.toISOString() ?? null,
      article: a.article,
      ...(a.exclusion ? { exclusion: a.exclusion } : {}),
      text: formatAdjustment(a, timeZone),
    };
  }
  return {
    initial: d.initialDeadline.toISOString(),
    initialBoundBy: d.initialBoundBy,
    initialBoundText: INITIAL_BOUND_TEXT[d.initialBoundBy],
    intermediate: d.intermediateDeadline.toISOString(),
    intermediateBasis: d.intermediateBasis,
    final: d.finalDeadline.toISOString(),
    finalBasis: d.finalBasis,
    adjustments,
  };
}
