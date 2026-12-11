import { describe, expect, it } from 'vitest';
import {
  caseDeadlines,
  checkSubmission,
  defaultSubmissionTime,
  draftKind,
  firstSubmission,
  isSubmittedLate,
  latestSubmission,
  nextReport,
  REGULATOR_REFERENCE_MAX,
  stageProgress,
  submissionNeedsLateReason,
  type Submission,
  type SubmissionRequest,
} from './submission';
import { resolveReportingCalendarConfig, type DeadlineResult } from './deadlines';

/** Defaults: DE / DE-HE, Europe/Berlin. */
const CAL = resolveReportingCalendarConfig({});
import type { ReportVersion } from './reportFields';

const approved = (over: Partial<ReportVersion> = {}): ReportVersion =>
  ({
    versionId: 'v2',
    kind: 'initial',
    body: {} as ReportVersion['body'],
    status: 'approved',
    draftedBy: 'rovo-agent',
    createdAt: '2026-12-10T10:00:00.000Z',
    approvedBy: 'acc-approver',
    approvedAt: '2026-12-10T11:00:00.000Z',
    hash: 'a'.repeat(64),
    prevHash: null,
    ...over,
  }) as ReportVersion;

const NOW = new Date('2026-12-10T12:00:00.000Z');
const req = (over: Partial<SubmissionRequest> = {}): SubmissionRequest => ({
  version: approved(),
  isNewestApproved: true,
  existing: [],
  submitterId: 'acc-submitter',
  regulatorReference: ' BaFin-2026-0042 ',
  submittedAt: '2026-12-10T11:30:00Z',
  now: NOW,
  deadline: null,
  ...over,
});
const error = (r: ReturnType<typeof checkSubmission>) => (r.ok ? null : r.error);

describe('checkSubmission', () => {
  it('records version, version hash, trimmed reference, normalized time and the submitter', () => {
    expect(checkSubmission(req())).toEqual({
      ok: true,
      value: {
        versionId: 'v2',
        versionHash: 'a'.repeat(64),
        regulatorReference: 'BaFin-2026-0042',
        submittedAt: '2026-12-10T11:30:00.000Z',
        submittedBy: 'acc-submitter',
        kind: 'initial',
      },
    });
    // a time zone offset is converted to UTC
    expect(checkSubmission(req({ submittedAt: '2026-12-10T12:30:00.000+0100' }))).toMatchObject({
      value: { submittedAt: '2026-12-10T11:30:00.000Z' },
    });
  });

  it('only the newest approved version, once; no four-eyes rule', () => {
    expect(error(checkSubmission(req({ version: approved({ status: 'draft', hash: undefined }) })))).toMatch(/not approved/);
    expect(error(checkSubmission(req({ isNewestApproved: false })))).toMatch(/newest approved/);
    const done = { versionId: 'v2' } as Submission;
    expect(error(checkSubmission(req({ existing: [done] })))).toMatch(/already recorded/);
    // the approver may record the submission
    expect(checkSubmission(req({ submitterId: 'acc-approver' })).ok).toBe(true);
    expect(error(checkSubmission(req({ submitterId: undefined })))).toMatch(/identified/);
  });

  it('reference is required, at most 200 characters', () => {
    expect(error(checkSubmission(req({ regulatorReference: '   ' })))).toMatch(/required/);
    expect(error(checkSubmission(req({ regulatorReference: 42 })))).toMatch(/required/);
    expect(checkSubmission(req({ regulatorReference: 'x'.repeat(REGULATOR_REFERENCE_MAX) })).ok).toBe(true);
    expect(error(checkSubmission(req({ regulatorReference: 'x'.repeat(REGULATOR_REFERENCE_MAX + 1) })))).toMatch(/at most 200/);
  });

  it('submittedAt: a timestamp, not before approvedAt, not after now + 5 minutes', () => {
    expect(error(checkSubmission(req({ submittedAt: 'yesterday' })))).toMatch(/timestamp/);
    expect(error(checkSubmission(req({ submittedAt: undefined })))).toMatch(/timestamp/);
    expect(checkSubmission(req({ submittedAt: '2026-12-10T11:00:00Z' })).ok).toBe(true);
    expect(error(checkSubmission(req({ submittedAt: '2026-12-10T10:59:59Z' })))).toMatch(/before the approval/);
    expect(checkSubmission(req({ submittedAt: '2026-12-10T12:05:00Z' })).ok).toBe(true);
    expect(error(checkSubmission(req({ submittedAt: '2026-12-10T12:05:01Z' })))).toMatch(/future/);
  });
});

const sub = (versionId: string, submittedAt: string, kind?: 'initial' | 'intermediate'): Submission => ({
  ...(kind ? { kind } : {}),
  versionId,
  versionHash: 'a'.repeat(64),
  regulatorReference: `ref-${versionId}`,
  submittedAt,
  submittedBy: 'acc',
  submissionHash: 'b'.repeat(64),
});

/** Only the two deadlines isSubmittedLate reads. */
const deadlinesOf = (initial: string, intermediate = '2026-12-13T13:40:00Z') =>
  ({ initialDeadline: new Date(initial), intermediateDeadline: new Date(intermediate) }) as DeadlineResult;

describe('first submission and late flag', () => {
  const deadline = deadlinesOf('2026-12-10T13:40:00Z');
  const onTime = sub('v2', '2026-12-10T13:00:00.000Z');
  const late = sub('v2', '2026-12-10T14:00:00.000Z');
  const correction = sub('v4', '2026-12-11T09:00:00.000Z');

  it('the earliest submission is the initial notification', () => {
    expect(firstSubmission([correction, onTime])).toBe(onTime);
    expect(firstSubmission([])).toBeNull();
    expect(firstSubmission(undefined)).toBeNull();
  });

  it('late when the first submission is after the initial deadline', () => {
    expect(isSubmittedLate(onTime, [onTime], deadline)).toBe(false);
    expect(isSubmittedLate(late, [late], deadline)).toBe(true);
    expect(isSubmittedLate(sub('v2', '2026-12-10T13:40:00.000Z'), undefined, deadline)).toBe(false);
  });

  it('a later submission of a corrected version is not a late initial notification', () => {
    expect(isSubmittedLate(correction, [onTime, correction], deadline)).toBe(false);
    expect(isSubmittedLate(late, [late], null)).toBe(false);
  });

  it('per kind: the first intermediate submission is measured against the intermediate deadline', () => {
    const d = deadlinesOf('2026-12-10T13:40:00Z', '2026-12-13T13:00:00Z');
    const initial = sub('v2', '2026-12-10T13:00:00.000Z');
    const onTimeIntermediate = sub('v3', '2026-12-13T12:00:00.000Z', 'intermediate');
    const lateIntermediate = sub('v3', '2026-12-13T14:00:00.000Z', 'intermediate');
    expect(firstSubmission([onTimeIntermediate, initial], 'intermediate')).toBe(onTimeIntermediate);
    // records without a kind are initial notifications
    expect(firstSubmission([onTimeIntermediate, initial], 'initial')).toBe(initial);
    expect(isSubmittedLate(onTimeIntermediate, [initial, onTimeIntermediate], d)).toBe(false);
    expect(isSubmittedLate(lateIntermediate, [initial, lateIntermediate], d)).toBe(true);
    // the intermediate report is not "the first submission" of the initial notification
    expect(isSubmittedLate(initial, [initial, lateIntermediate], d)).toBe(false);
  });
});

describe('late reason at submission', () => {
  // Approved 11:00 on time; initial deadline 11:15; submitted 11:30 (late).
  const deadline = new Date('2026-12-10T11:15:00Z');
  const lateReq = (over: Partial<SubmissionRequest> = {}) => req({ deadline, ...over });

  it('needed only for a first, late submission of a version approved without a reason', () => {
    const at = new Date('2026-12-10T11:30:00Z');
    expect(submissionNeedsLateReason(approved(), [], at, deadline)).toBe(true);
    expect(submissionNeedsLateReason(approved(), [], new Date('2026-12-10T11:15:00Z'), deadline)).toBe(false);
    expect(submissionNeedsLateReason(approved({ lateSubmissionReason: 'Approved late because of the outage' }), [], at, deadline)).toBe(false);
    expect(submissionNeedsLateReason(approved(), [sub('v1', '2026-12-10T11:10:00.000Z')], at, deadline)).toBe(false);
    expect(submissionNeedsLateReason(approved(), [], at, null)).toBe(false);
    // an initial submission does not count for the intermediate report
    const intermediate = approved({ versionId: 'v3', kind: 'intermediate' });
    expect(submissionNeedsLateReason(intermediate, [sub('v1', '2026-12-10T11:10:00.000Z')], at, deadline)).toBe(true);
    expect(submissionNeedsLateReason(intermediate, [sub('v3', '2026-12-10T11:10:00.000Z', 'intermediate')], at, deadline)).toBe(false);
  });

  it('the late message names the report kind', () => {
    const r = checkSubmission(lateReq({ version: approved({ kind: 'intermediate' }) }));
    expect(error(r)).toMatch(/^The intermediate report is overdue/);
    expect(checkSubmission(lateReq({ version: approved({ kind: 'intermediate' }), lateReason: 'x'.repeat(20) }))).toMatchObject({
      ok: true,
      value: { kind: 'intermediate' },
    });
  });

  it('refuses a late submission without a reason of at least 20 characters', () => {
    expect(error(checkSubmission(lateReq()))).toMatch(/reason for late submission of at least 20 characters/);
    expect(error(checkSubmission(lateReq({ lateReason: ' '.repeat(5) + 'x'.repeat(19) })))).toMatch(/at least 20/);
  });

  it('stores the trimmed reason in the submission content', () => {
    const r = checkSubmission(lateReq({ lateReason: '  Regulator portal was unavailable until 11:25.  ' }));
    expect(r).toMatchObject({ ok: true, value: { lateSubmissionReason: 'Regulator portal was unavailable until 11:25.' } });
  });

  it('an approval reason is reused: nothing is asked or stored', () => {
    const r = checkSubmission(lateReq({ version: approved({ lateSubmissionReason: 'Approved late because of the outage' }) }));
    expect(r.ok).toBe(true);
    expect(r.ok && 'lateSubmissionReason' in r.value).toBe(false);
  });

  it('on time: no reason, even if one is sent', () => {
    const r = checkSubmission(lateReq({ submittedAt: '2026-12-10T11:10:00Z', lateReason: 'ignored because it is on time' }));
    expect(r.ok && 'lateSubmissionReason' in r.value).toBe(false);
  });
});

describe('stage and deadlines from submissions', () => {
  const c = {
    awarenessAt: '2026-12-10T09:15:00.000Z',
    classifiedMajorAt: '2026-12-10T09:40:00.000Z',
    // Art. 5(5): no weekend extension for the initial and intermediate reports (2026-12-13 is a Sunday)
    entity: { name: 'NovaBank', lei: '', type: 'credit-institution', memberState: 'DE' },
  };
  const initial = sub('v1', '2026-12-10T12:00:00.000Z');
  const intermediate = sub('v2', '2026-12-12T08:30:00.000Z', 'intermediate');
  const update = sub('v3', '2026-12-13T10:00:00.000Z', 'intermediate');

  it('nextReport and draftKind: initial, then intermediate, then final', () => {
    expect(nextReport(undefined)).toBe('initial');
    expect(draftKind(undefined)).toBe('initial');
    expect(nextReport([initial])).toBe('intermediate');
    expect(draftKind([initial])).toBe('intermediate');
    expect(nextReport([initial, intermediate])).toBe('final');
    expect(stageProgress('intermediate').map((s) => s.status)).toEqual(['visited', 'current', 'unvisited']);
    expect(stageProgress('initial').map((s) => s.status)).toEqual(['current', 'unvisited', 'unvisited']);
  });

  it('projected deadlines until submissions are recorded', () => {
    const d = caseDeadlines({ ...c, submissions: [] }, CAL)!;
    expect(d.initialDeadline.toISOString()).toBe('2026-12-10T13:40:00.000Z');
    expect(d.intermediateBasis).toBe('projected');
    expect(d.finalBasis).toBe('projected');
    expect(caseDeadlines({ ...c, classifiedMajorAt: undefined }, CAL)).toBeNull();
  });

  it('intermediate from the initial submission + 72h; final switches to the latest intermediate submission + 1 month', () => {
    const afterInitial = caseDeadlines({ ...c, submissions: [initial] }, CAL)!;
    expect(afterInitial.intermediateDeadline.toISOString()).toBe('2026-12-13T12:00:00.000Z');
    expect(afterInitial.intermediateBasis).toBe('submitted');
    expect(afterInitial.finalDeadline.toISOString()).toBe('2027-01-13T12:00:00.000Z');
    expect(afterInitial.finalBasis).toBe('projected');

    const afterIntermediate = caseDeadlines({ ...c, submissions: [initial, intermediate] }, CAL)!;
    expect(afterIntermediate.intermediateDeadline.toISOString()).toBe('2026-12-13T12:00:00.000Z');
    expect(afterIntermediate.finalDeadline.toISOString()).toBe('2027-01-12T08:30:00.000Z');
    expect(afterIntermediate.finalBasis).toBe('submitted');

    // an updated intermediate report moves the final deadline
    expect(latestSubmission([initial, update, intermediate], 'intermediate')).toBe(update);
    expect(caseDeadlines({ ...c, submissions: [initial, intermediate, update] }, CAL)!.finalDeadline.toISOString()).toBe(
      '2027-01-13T10:00:00.000Z',
    );
  });
});

describe('submission time at minute precision', () => {
  const at0742 = approved({ approvedAt: '2026-12-10T07:17:42.000Z' });
  const at = (submittedAt: string) => checkSubmission(req({ version: at0742, submittedAt, now: new Date('2026-12-10T07:20:00Z') }));

  it('the approval minute itself is not before the approval', () => {
    expect(at('2026-12-10T07:17:00Z').ok).toBe(true);
    expect(error(at('2026-12-10T07:16:59Z'))).toMatch(/before the approval/);
  });

  it('default: max(now, approvedAt), rounded up to the next minute', () => {
    // approved 07:17:42, form opened at 07:17:50 -> 07:18 (was 07:17, refused)
    expect(defaultSubmissionTime(new Date('2026-12-10T07:17:50Z'), '2026-12-10T07:17:42.000Z').toISOString()).toBe('2026-12-10T07:18:00.000Z');
    // clock behind the approval time -> the approval time, rounded up
    expect(defaultSubmissionTime(new Date('2026-12-10T07:17:30Z'), '2026-12-10T07:17:42.000Z').toISOString()).toBe('2026-12-10T07:18:00.000Z');
    expect(defaultSubmissionTime(new Date('2026-12-10T09:00:01Z'), '2026-12-10T07:17:42.000Z').toISOString()).toBe('2026-12-10T09:01:00.000Z');
    expect(defaultSubmissionTime(new Date('2026-12-10T09:00:00Z')).toISOString()).toBe('2026-12-10T09:00:00.000Z');
    // the default is always accepted by the server
    expect(at(defaultSubmissionTime(new Date('2026-12-10T07:17:43Z'), at0742.approvedAt).toISOString()).ok).toBe(true);
  });
});
