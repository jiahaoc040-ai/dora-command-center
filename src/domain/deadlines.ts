/**
 * DORA major ICT incident reporting deadlines.
 *
 * Pure TypeScript, no Forge or DOM dependencies. All arithmetic is done in UTC
 * on epoch milliseconds, so the host time zone never affects the result.
 *
 * Rules (as specified for this spike):
 *   initial      = min(classifiedMajorAt + 4h, awarenessAt + 24h)
 *   intermediate = (initialSubmittedAt ?? initial deadline) + 72h
 *   final        = latestIntermediateSubmittedAt + 1 calendar month
 *                  (projected from the intermediate deadline until one is submitted)
 */

const HOUR_MS = 60 * 60 * 1000;

export type DeadlineBasis = 'submitted' | 'projected';

export interface DeadlineInput {
  awarenessAt: Date;
  classifiedMajorAt: Date;
  initialSubmittedAt?: Date;
  latestIntermediateSubmittedAt?: Date;
}

export interface DeadlineResult {
  initialDeadline: Date;
  /** Which of the two initial-report limits bound the deadline. */
  initialBoundBy: 'classification+4h' | 'awareness+24h';
  intermediateDeadline: Date;
  /** 'submitted' if counted from the actual initial submission, else from the initial deadline. */
  intermediateBasis: DeadlineBasis;
  finalDeadline: Date;
  /** 'submitted' if counted from the latest intermediate submission, else from the intermediate deadline. */
  finalBasis: DeadlineBasis;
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

export function computeDeadlines(input: DeadlineInput): DeadlineResult {
  assertValid('awarenessAt', input.awarenessAt);
  assertValid('classifiedMajorAt', input.classifiedMajorAt);
  assertValid('initialSubmittedAt', input.initialSubmittedAt);
  assertValid('latestIntermediateSubmittedAt', input.latestIntermediateSubmittedAt);

  const byClassification = addHours(input.classifiedMajorAt, 4);
  const byAwareness = addHours(input.awarenessAt, 24);
  // Ties go to classification+4h; the date is the same either way.
  const classificationBinds = byClassification.getTime() <= byAwareness.getTime();
  const initialDeadline = classificationBinds ? byClassification : byAwareness;

  const intermediateBasis: DeadlineBasis = input.initialSubmittedAt ? 'submitted' : 'projected';
  const intermediateDeadline = addHours(input.initialSubmittedAt ?? initialDeadline, 72);

  const finalBasis: DeadlineBasis = input.latestIntermediateSubmittedAt ? 'submitted' : 'projected';
  const finalDeadline = addCalendarMonthsUtc(
    input.latestIntermediateSubmittedAt ?? intermediateDeadline,
    1,
  );

  return {
    initialDeadline,
    initialBoundBy: classificationBinds ? 'classification+4h' : 'awareness+24h',
    intermediateDeadline,
    intermediateBasis,
    finalDeadline,
    finalBasis,
  };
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
