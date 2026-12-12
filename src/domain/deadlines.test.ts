import { describe, expect, it } from 'vitest';
import {
  addCalendarMonthsUtc,
  basisLabel,
  computeDeadlines,
  deadlineState,
  formatOverdue,
  formatRemaining,
  msRemaining,
  adjustDeadline,
  deadlinesJson,
  extensionRules,
  formatAdjustment,
  INITIAL_BOUND_TEXT,
  localNoon,
  reportingCalendar,
  resolveReportingCalendarConfig,
  type DeadlineKind,
  type ReportingCalendarConfig,
} from './deadlines';

const utc = (iso: string) => new Date(iso);
const iso = (d: Date) => d.toISOString();

describe('initial deadline: min(classified+4h, awareness+24h) (Art. 5(1)(a)); classified+4h when classified after 24h (Art. 5(2))', () => {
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

  it('classified after awareness+24h: classification + 4h under Art. 5(2), not already overdue', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T08:00:00Z'),
      classifiedMajorAt: utc('2026-03-12T08:00:00Z'),
    });
    expect(iso(r.initialDeadline)).toBe('2026-03-12T12:00:00.000Z');
    expect(r.initialBoundBy).toBe('late-classification+4h');
    expect(msRemaining(r.initialDeadline, utc('2026-03-12T08:00:00Z'))).toBe(4 * 3600_000);
  });

  it('classified exactly 24h after awareness is "within 24 hours": Art. 5(1)(a), capped at awareness+24h', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T08:00:00Z'),
      classifiedMajorAt: utc('2026-03-11T08:00:00Z'),
    });
    expect(iso(r.initialDeadline)).toBe('2026-03-11T08:00:00.000Z');
    expect(r.initialBoundBy).toBe('awareness+24h');
  });

  it('classified 24h and 1 minute after awareness: Art. 5(2), classification + 4h', () => {
    const r = computeDeadlines({
      awarenessAt: utc('2026-03-10T08:00:00Z'),
      classifiedMajorAt: utc('2026-03-11T08:01:00Z'),
    });
    expect(iso(r.initialDeadline)).toBe('2026-03-11T12:01:00.000Z');
    expect(r.initialBoundBy).toBe('late-classification+4h');
    // the intermediate report is projected from the Art. 5(2) deadline
    expect(iso(r.intermediateDeadline)).toBe('2026-03-14T12:01:00.000Z');
  });

  it('the tooltip text names the rule in force', () => {
    expect(INITIAL_BOUND_TEXT).toEqual({
      'classification+4h': 'Bound by classification + 4 hours (Art. 5(1)(a))',
      'awareness+24h': 'Bound by awareness + 24 hours (Art. 5(1)(a))',
      'late-classification+4h': 'Classified more than 24 hours after awareness: classification + 4 hours (Art. 5(2))',
    });
    const d = computeDeadlines({ awarenessAt: utc('2026-03-10T08:00:00Z'), classifiedMajorAt: utc('2026-03-12T08:00:00Z') });
    expect(deadlinesJson(d, 'Europe/Berlin')).toMatchObject({
      initialBoundBy: 'late-classification+4h',
      initialBoundText: 'Classified more than 24 hours after awareness: classification + 4 hours (Art. 5(2))',
    });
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

describe('weekends and bank holidays (Delegated Regulation (EU) 2025/301 Art. 5(4)-(6))', () => {
  const config = (over: Partial<ReportingCalendarConfig> = {}): ReportingCalendarConfig => ({
    ...resolveReportingCalendarConfig({}),
    ...over,
  });
  /** An entity Art. 5(5) does not name: Art. 5(4) applies to all three reports. */
  const PAYMENT = reportingCalendar(config(), 'payment-institution');
  const BANK = reportingCalendar(config(), 'credit-institution');
  const adjusted = (iso: string, kind: DeadlineKind = 'initial', cal = PAYMENT) => adjustDeadline(new Date(iso), kind, cal);
  const text = (iso: string, kind: DeadlineKind = 'initial', cal = PAYMENT) => {
    const a = adjusted(iso, kind, cal);
    return a ? formatAdjustment(a, 'Europe/Berlin') : null;
  };

  it('defaults: DE, DE-HE, Europe/Berlin, no Art. 5(5) / 5(6) flags', () => {
    expect(resolveReportingCalendarConfig({})).toEqual({
      country: 'DE',
      region: 'DE-HE',
      timeZone: 'Europe/Berlin',
      nis2EssentialOrImportant: false,
      competentAuthorityDecision: false,
    });
    expect(
      resolveReportingCalendarConfig({
        ENTITY_COUNTRY: 'de',
        ENTITY_HOLIDAY_REGION: 'de-by',
        ENTITY_TIMEZONE: 'Europe/Berlin',
        ENTITY_NIS2_ESSENTIAL_OR_IMPORTANT: 'true',
        ENTITY_ART5_6_DECISION: 'TRUE',
      }),
    ).toMatchObject({ region: 'DE-BY', nis2EssentialOrImportant: true, competentAuthorityDecision: true });
  });

  it('a working day is not adjusted, whatever the time', () => {
    expect(adjusted('2026-12-11T22:59:00Z')).toBeNull(); // Friday 23:59 CET
    expect(adjusted('2026-12-24T10:00:00Z')).toBeNull(); // Christmas Eve is not a public holiday
    expect(adjusted('2026-12-31T10:00:00Z')).toBeNull();
  });

  it('Saturday and Sunday: noon of Monday', () => {
    expect(text('2026-12-12T09:00:00Z')).toBe('2026-12-12 (Saturday) → 2026-12-14 12:00 CET (Art. 5(4))');
    expect(text('2026-12-13T22:00:00Z')).toBe('2026-12-13 (Sunday) → 2026-12-14 12:00 CET (Art. 5(4))');
    expect(adjusted('2026-12-12T09:00:00Z')!.extendedTo!.toISOString()).toBe('2026-12-14T11:00:00.000Z');
  });

  it('the calendar date is the local one: Friday 23:30 UTC is Saturday in Frankfurt', () => {
    expect(text('2026-12-11T23:30:00Z')).toBe('2026-12-12 (Saturday) → 2026-12-14 12:00 CET (Art. 5(4))');
  });

  it('Christmas: 25 December (Friday) and 26 December (Saturday), then Sunday: noon of Monday 28', () => {
    expect(text('2026-12-25T08:00:00Z')).toBe('2026-12-25 (holiday: 1. Weihnachtstag) → 2026-12-28 12:00 CET (Art. 5(4))');
    // the example of the specification: a holiday on a Saturday is named as the holiday
    expect(text('2026-12-26T03:00:00Z')).toBe('2026-12-26 (holiday: 2. Weihnachtstag) → 2026-12-28 12:00 CET (Art. 5(4))');
  });

  it('Easter: Good Friday and Easter Monday chain to Tuesday, in summer time (CEST)', () => {
    expect(text('2026-04-03T10:00:00Z')).toBe('2026-04-03 (holiday: Karfreitag) → 2026-04-07 12:00 CEST (Art. 5(4))');
    expect(text('2026-04-06T10:00:00Z')).toBe('2026-04-06 (holiday: Ostermontag) → 2026-04-07 12:00 CEST (Art. 5(4))');
    expect(adjusted('2026-04-06T10:00:00Z')!.extendedTo!.toISOString()).toBe('2026-04-07T10:00:00.000Z');
  });

  it('across the year end: New Year on Friday 2027 / Saturday 2028', () => {
    expect(text('2027-01-01T08:00:00Z')).toBe('2027-01-01 (holiday: Neujahr) → 2027-01-04 12:00 CET (Art. 5(4))');
    expect(text('2027-12-31T23:30:00Z')).toBe('2028-01-01 (holiday: Neujahr) → 2028-01-03 12:00 CET (Art. 5(4))');
  });

  it('consecutive: Ascension Thursday is followed by a working Friday; Whit Monday after a weekend', () => {
    expect(text('2026-05-14T10:00:00Z')).toBe('2026-05-14 (holiday: Christi Himmelfahrt) → 2026-05-15 12:00 CEST (Art. 5(4))');
    expect(text('2026-05-23T10:00:00Z')).toBe('2026-05-23 (Saturday) → 2026-05-26 12:00 CEST (Art. 5(4))');
  });

  it('state holidays follow ENTITY_HOLIDAY_REGION: Corpus Christi in Hesse, not in Berlin', () => {
    expect(text('2026-06-04T10:00:00Z')).toBe('2026-06-04 (holiday: Fronleichnam) → 2026-06-05 12:00 CEST (Art. 5(4))');
    expect(adjusted('2026-06-04T10:00:00Z', 'initial', reportingCalendar(config({ region: 'DE-BE' }), 'payment-institution'))).toBeNull();
  });

  it('late classification (Art. 5(2)) on a weekend: extended for an entity Art. 5(5) does not name, not for a credit institution', () => {
    // aware Wednesday 09:00 CET, classified Saturday 06:00 CET (more than 24h later): limit Saturday 10:00 CET
    const input = { awarenessAt: utc('2026-12-09T08:00:00Z'), classifiedMajorAt: utc('2026-12-12T05:00:00Z') };
    const payment = computeDeadlines(input, PAYMENT);
    expect(payment.initialBoundBy).toBe('late-classification+4h');
    expect(iso(payment.adjustments.initial!.original)).toBe('2026-12-12T09:00:00.000Z');
    expect(iso(payment.initialDeadline)).toBe('2026-12-14T11:00:00.000Z');
    const bank = computeDeadlines(input, BANK);
    expect(bank.initialBoundBy).toBe('late-classification+4h');
    expect(iso(bank.initialDeadline)).toBe('2026-12-12T09:00:00.000Z');
    expect(bank.adjustments.initial).toMatchObject({ extendedTo: null, article: 'Art. 5(5)', exclusion: 'credit institution' });
  });

  it('daylight saving changes: noon is local noon', () => {
    expect(localNoon('2026-03-30', 'Europe/Berlin').toISOString()).toBe('2026-03-30T10:00:00.000Z');
    expect(localNoon('2026-10-26', 'Europe/Berlin').toISOString()).toBe('2026-10-26T11:00:00.000Z');
    expect(text('2026-03-28T23:30:00Z')).toBe('2026-03-29 (Sunday) → 2026-03-30 12:00 CEST (Art. 5(4))');
  });

  it('Art. 5(5): credit institutions get no extension for the initial and intermediate reports; the final report does', () => {
    expect(text('2026-12-26T03:00:00Z', 'initial', BANK)).toBe(
      '2026-12-26 (holiday: 2. Weihnachtstag): not extended, Art. 5(5) (credit institution)',
    );
    expect(adjusted('2026-12-26T03:00:00Z', 'intermediate', BANK)).toMatchObject({ extendedTo: null, article: 'Art. 5(5)' });
    expect(adjusted('2026-12-26T03:00:00Z', 'final', BANK)).toMatchObject({ article: 'Art. 5(4)' });
    for (const type of ['central-counterparty', 'trading-venue-operator']) {
      expect(extensionRules(type, config()).initial).toMatchObject({ applies: false, article: 'Art. 5(5)' });
    }
  });

  it('Art. 5(5) NIS2 essential / important entities and Art. 5(6) competent authority decisions', () => {
    expect(extensionRules('payment-institution', config({ nis2EssentialOrImportant: true }))).toEqual({
      initial: { applies: false, article: 'Art. 5(5)', exclusion: 'essential or important entity under Directive (EU) 2022/2555' },
      intermediate: { applies: false, article: 'Art. 5(5)', exclusion: 'essential or important entity under Directive (EU) 2022/2555' },
      final: { applies: true },
    });
    expect(extensionRules('payment-institution', config({ competentAuthorityDecision: true })).intermediate).toEqual({
      applies: false,
      article: 'Art. 5(6)',
      exclusion: 'competent authority decision',
    });
    expect(extensionRules('payment-institution', config())).toEqual({
      initial: { applies: true },
      intermediate: { applies: true },
      final: { applies: true },
    });
  });

  it('computeDeadlines: the deadline in force is extended, and projections count from it', () => {
    // classified Saturday 2026-12-12 08:00 UTC: initial limit 12:00 UTC (Saturday) -> Monday 12:00 CET
    const d = computeDeadlines(
      { awarenessAt: new Date('2026-12-12T07:00:00Z'), classifiedMajorAt: new Date('2026-12-12T08:00:00Z') },
      PAYMENT,
    );
    expect(d.initialDeadline.toISOString()).toBe('2026-12-14T11:00:00.000Z');
    expect(d.adjustments.initial).toMatchObject({ reason: 'Saturday', article: 'Art. 5(4)' });
    // intermediate projected from the extended initial deadline: Thursday 17, a working day
    expect(d.intermediateDeadline.toISOString()).toBe('2026-12-17T11:00:00.000Z');
    expect(d.adjustments.intermediate).toBeUndefined();
    // final: 2027-01-17 is a Sunday -> Monday 18 noon
    expect(d.finalDeadline.toISOString()).toBe('2027-01-18T11:00:00.000Z');
    expect(d.adjustments.final).toMatchObject({ reason: 'Sunday', original: new Date('2027-01-17T11:00:00Z') });

    const bank = computeDeadlines(
      { awarenessAt: new Date('2026-12-12T07:00:00Z'), classifiedMajorAt: new Date('2026-12-12T08:00:00Z') },
      BANK,
    );
    expect(bank.initialDeadline.toISOString()).toBe('2026-12-12T12:00:00.000Z');
    expect(bank.adjustments.initial).toMatchObject({ extendedTo: null, article: 'Art. 5(5)' });

    // without a calendar, as before
    expect(computeDeadlines({ awarenessAt: new Date('2026-12-12T07:00:00Z'), classifiedMajorAt: new Date('2026-12-12T08:00:00Z') }).adjustments).toEqual({});
  });

  it('deadlinesJson carries the adjustments with their text', () => {
    const d = computeDeadlines(
      { awarenessAt: new Date('2026-12-26T00:00:00Z'), classifiedMajorAt: new Date('2026-12-25T23:00:00Z') },
      PAYMENT,
    );
    expect(deadlinesJson(d, 'Europe/Berlin').adjustments.initial).toEqual({
      original: '2026-12-26T03:00:00.000Z',
      reason: 'holiday: 2. Weihnachtstag',
      extendedTo: '2026-12-28T11:00:00.000Z',
      article: 'Art. 5(4)',
      text: '2026-12-26 (holiday: 2. Weihnachtstag) → 2026-12-28 12:00 CET (Art. 5(4))',
    });
  });
});
