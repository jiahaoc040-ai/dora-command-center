import { describe, expect, it } from 'vitest';
import {
  addCalendarMonthsUtc,
  basisLabel,
  computeDeadlines,
  deadlineState,
  formatOverdue,
  formatRemaining,
  msRemaining,
} from './deadlines';

const utc = (iso: string) => new Date(iso);
const iso = (d: Date) => d.toISOString();

describe('initial deadline = min(classified+4h, awareness+24h)', () => {
  it('uses classification+4h when classification comes early', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T08:00:00Z'),
      classifiedMajorAt: utc('2026-03-10T10:00:00Z'),
    });
    expect(iso(r.initialDeadline)).toBe('2026-03-10T14:00:00.000Z');
    expect(r.initialBoundBy).toBe('classification+4h');
  });

  it('caps at awareness+24h when classification comes late', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T08:00:00Z'),
      classifiedMajorAt: utc('2026-03-11T06:00:00Z'), // +4h = 10:00 next day > 08:00
    });
    expect(iso(r.initialDeadline)).toBe('2026-03-11T08:00:00.000Z');
    expect(r.initialBoundBy).toBe('awareness+24h');
  });

  it('tie: both limits equal (classified exactly 20h after awareness)', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T08:00:00Z'),
      classifiedMajorAt: utc('2026-03-11T04:00:00Z'),
    });
    expect(iso(r.initialDeadline)).toBe('2026-03-11T08:00:00.000Z');
    expect(r.initialBoundBy).toBe('classification+4h');
  });

  it('classified after awareness+24h: deadline already passed at classification', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T08:00:00Z'),
      classifiedMajorAt: utc('2026-03-12T08:00:00Z'),
    });
    expect(iso(r.initialDeadline)).toBe('2026-03-11T08:00:00.000Z');
    expect(msRemaining(r.initialDeadline, utc('2026-03-12T08:00:00Z'))).toBeLessThan(0);
  });

  it('crosses the UTC day and year boundary', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-12-31T22:00:00Z'),
      classifiedMajorAt: utc('2026-12-31T23:30:00Z'),
    });
    expect(iso(r.initialDeadline)).toBe('2027-01-01T03:30:00.000Z');
  });

  it('input given with a non-UTC offset is normalised to UTC', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T10:00:00+02:00'), // 08:00Z
      classifiedMajorAt: utc('2026-03-10T12:00:00+02:00'), // 10:00Z
    });
    expect(iso(r.initialDeadline)).toBe('2026-03-10T14:00:00.000Z');
  });

  it('EU DST change does not shift the result (UTC hours, not wall-clock hours)', () => {
    // 2026-03-29 01:00Z is when CET -> CEST.
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-28T23:00:00Z'),
      classifiedMajorAt: utc('2026-03-28T23:30:00Z'),
    });
    expect(iso(r.initialDeadline)).toBe('2026-03-29T03:30:00.000Z');
  });
});

describe('intermediate deadline = initial + 72h', () => {
  it('projects from the initial deadline when nothing has been submitted', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T08:00:00Z'),
      classifiedMajorAt: utc('2026-03-10T10:00:00Z'),
    });
    expect(iso(r.intermediateDeadline)).toBe('2026-03-13T14:00:00.000Z');
    expect(r.intermediateBasis).toBe('projected');
  });

  it('counts from the actual initial submission when present', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T08:00:00Z'),
      classifiedMajorAt: utc('2026-03-10T10:00:00Z'),
      initialSubmittedAt: utc('2026-03-10T12:15:00Z'),
    });
    expect(iso(r.intermediateDeadline)).toBe('2026-03-13T12:15:00.000Z');
    expect(r.intermediateBasis).toBe('submitted');
  });

  it('crosses Feb 28 -> Mar 1 in a non-leap year', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-02-26T00:00:00Z'),
      classifiedMajorAt: utc('2026-02-26T00:00:00Z'),
      initialSubmittedAt: utc('2026-02-26T12:00:00Z'),
    });
    expect(iso(r.intermediateDeadline)).toBe('2026-03-01T12:00:00.000Z');
  });

  it('crosses Feb 29 in a leap year', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2028-02-27T00:00:00Z'),
      classifiedMajorAt: utc('2028-02-27T00:00:00Z'),
      initialSubmittedAt: utc('2028-02-27T12:00:00Z'),
    });
    expect(iso(r.intermediateDeadline)).toBe('2028-03-01T12:00:00.000Z');
  });
});

describe('final deadline = latest intermediate + 1 calendar month', () => {
  const base = {
    awarenessAt: utc('2026-01-01T00:00:00Z'),
    classifiedMajorAt: utc('2026-01-01T00:00:00Z'),
    initialSubmittedAt: utc('2026-01-01T01:00:00Z'),
  };

  it('Jan 31 + 1 month = Feb 28 (non-leap), time kept', () => {
    const r = computeDeadlines({ ...base, latestIntermediateSubmittedAt: utc('2026-01-31T16:45:00Z') });
    expect(iso(r.finalDeadline)).toBe('2026-02-28T16:45:00.000Z');
    expect(r.finalBasis).toBe('submitted');
  });

  it('Jan 31 + 1 month = Feb 29 (leap year)', () => {
    const r = computeDeadlines({ ...base, latestIntermediateSubmittedAt: utc('2028-01-31T09:00:00Z') });
    expect(iso(r.finalDeadline)).toBe('2028-02-29T09:00:00.000Z');
  });

  it('Mar 31 + 1 month = Apr 30', () => {
    const r = computeDeadlines({ ...base, latestIntermediateSubmittedAt: utc('2026-03-31T00:00:00Z') });
    expect(iso(r.finalDeadline)).toBe('2026-04-30T00:00:00.000Z');
  });

  it('Dec 15 + 1 month rolls the year', () => {
    const r = computeDeadlines({ ...base, latestIntermediateSubmittedAt: utc('2026-12-15T23:59:59.999Z') });
    expect(iso(r.finalDeadline)).toBe('2027-01-15T23:59:59.999Z');
  });

  it('Feb 28 + 1 month = Mar 28 (no end-of-month snapping)', () => {
    const r = computeDeadlines({ ...base, latestIntermediateSubmittedAt: utc('2026-02-28T10:00:00Z') });
    expect(iso(r.finalDeadline)).toBe('2026-03-28T10:00:00.000Z');
  });

  it('23:30Z on Jan 31 stays Jan 31 in UTC even if that is Feb 1 locally', () => {
    const r = computeDeadlines({ ...base, latestIntermediateSubmittedAt: utc('2026-01-31T23:30:00Z') });
    expect(iso(r.finalDeadline)).toBe('2026-02-28T23:30:00.000Z');
  });

  it('projects from the intermediate deadline before any intermediate report', () => {
    const r = computeDeadlines(base); // intermediate = Jan 1 01:00 + 72h = Jan 4 01:00
    expect(iso(r.intermediateDeadline)).toBe('2026-01-04T01:00:00.000Z');
    expect(iso(r.finalDeadline)).toBe('2026-02-04T01:00:00.000Z');
    expect(r.finalBasis).toBe('projected');
  });
});

describe('addCalendarMonthsUtc', () => {
  it('handles negative and multi-year offsets', () => {
    expect(iso(addCalendarMonthsUtc(utc('2026-03-31T00:00:00Z'), -1))).toBe('2026-02-28T00:00:00.000Z');
    expect(iso(addCalendarMonthsUtc(utc('2026-01-31T00:00:00Z'), 25))).toBe('2028-02-29T00:00:00.000Z');
  });

  it('does not mutate its input', () => {
    const d = utc('2026-01-31T00:00:00Z');
    addCalendarMonthsUtc(d, 1);
    expect(iso(d)).toBe('2026-01-31T00:00:00.000Z');
  });
});

describe('validation and formatting', () => {
  it('rejects invalid dates', () => {
    expect(() =>
      computeDeadlines({ awarenessAt: new Date('nope'), classifiedMajorAt: utc('2026-01-01T00:00:00Z') }),
    ).toThrow(RangeError);
  });

  it('formats remaining and overdue time', () => {
    expect(formatRemaining(3 * 3600_000 + 5 * 60_000)).toBe('3h 05m left');
    expect(formatRemaining(26 * 3600_000)).toBe('1d 2h 00m left');
    expect(formatRemaining(-(62 * 60_000))).toBe('overdue by 1h 02m');
  });
});

describe('deadlineState / formatOverdue', () => {
  const deadline = new Date('2026-12-10T14:40:00Z');

  it('pending before the deadline', () => {
    expect(deadlineState(deadline, new Date('2026-12-10T12:00:00Z'))).toEqual({ kind: 'pending', remainingMs: 160 * 60_000 });
  });

  it('overdue once passed without approval', () => {
    const s = deadlineState(deadline, new Date('2026-12-10T16:45:30Z'));
    expect(s).toEqual({ kind: 'overdue', overdueMs: (2 * 60 + 5) * 60_000 + 30_000 });
    expect(formatOverdue(s.kind === 'overdue' ? s.overdueMs : 0)).toBe('Overdue by 2h 05m');
    expect(formatOverdue(27 * 3600_000)).toBe('Overdue by 1d 3h 00m');
  });

  it('approved: on time or late, never overdue', () => {
    const now = new Date('2026-12-11T00:00:00Z');
    expect(deadlineState(deadline, now, new Date('2026-12-10T14:00:00Z'))).toMatchObject({ kind: 'approved', late: false });
    expect(deadlineState(deadline, now, new Date('2026-12-10T15:00:00Z'))).toMatchObject({ kind: 'approved', late: true });
  });

  it('exactly at the deadline is not overdue', () => {
    expect(deadlineState(deadline, deadline).kind).toBe('pending');
  });
});

describe('intermediate deadline: projected until the initial notification is submitted', () => {
  const awarenessAt = new Date('2026-12-10T09:15:00Z');
  const classifiedMajorAt = new Date('2026-12-10T09:40:00Z');

  it('projected from the initial deadline + 72h without a submission', () => {
    const r = computeDeadlines({ awarenessAt, classifiedMajorAt });
    expect(r.intermediateDeadline.toISOString()).toBe('2026-12-13T13:40:00.000Z');
    expect(basisLabel(r.intermediateBasis)).toBe('projected');
    expect(basisLabel(r.finalBasis)).toBe('projected');
  });

  it('switches to submittedAt + 72h once submitted; final stays projected', () => {
    const r = computeDeadlines({ awarenessAt, classifiedMajorAt, initialSubmittedAt: new Date('2026-12-10T12:05:00Z') });
    expect(r.intermediateDeadline.toISOString()).toBe('2026-12-13T12:05:00.000Z');
    expect(basisLabel(r.intermediateBasis)).toBe('from submission');
    expect(r.finalDeadline.toISOString()).toBe('2027-01-13T12:05:00.000Z');
    expect(basisLabel(r.finalBasis)).toBe('projected');
  });

  it('deadlineState: submitted on time or late wins over approved', () => {
    const deadline = new Date('2026-12-10T13:40:00Z');
    const now = new Date('2026-12-11T00:00:00Z');
    const approvedAt = new Date('2026-12-10T12:00:00Z');
    expect(deadlineState(deadline, now, approvedAt, new Date('2026-12-10T13:00:00Z'))).toMatchObject({ kind: 'submitted', late: false });
    expect(deadlineState(deadline, now, approvedAt, new Date('2026-12-10T14:00:00Z'))).toMatchObject({ kind: 'submitted', late: true });
    expect(deadlineState(deadline, now, approvedAt, null)).toMatchObject({ kind: 'approved', late: false });
  });
});
