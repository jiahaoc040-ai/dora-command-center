import { describe, expect, it } from 'vitest';
import {
  checkSubmission,
  firstSubmission,
  isSubmittedLate,
  REGULATOR_REFERENCE_MAX,
  submissionNeedsLateReason,
  type Submission,
  type SubmissionRequest,
} from './submission';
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
  initialDeadline: null,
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

const sub = (versionId: string, submittedAt: string): Submission => ({
  versionId,
  versionHash: 'a'.repeat(64),
  regulatorReference: `ref-${versionId}`,
  submittedAt,
  submittedBy: 'acc',
  submissionHash: 'b'.repeat(64),
});

describe('first submission and late flag', () => {
  const deadline = new Date('2026-12-10T13:40:00Z');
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
});

describe('late reason at submission', () => {
  // Approved 11:00 on time; initial deadline 11:15; submitted 11:30 (late).
  const deadline = new Date('2026-12-10T11:15:00Z');
  const lateReq = (over: Partial<SubmissionRequest> = {}) => req({ initialDeadline: deadline, ...over });

  it('needed only for a first, late submission of a version approved without a reason', () => {
    const at = new Date('2026-12-10T11:30:00Z');
    expect(submissionNeedsLateReason(approved(), [], at, deadline)).toBe(true);
    expect(submissionNeedsLateReason(approved(), [], new Date('2026-12-10T11:15:00Z'), deadline)).toBe(false);
    expect(submissionNeedsLateReason(approved({ lateSubmissionReason: 'Approved late because of the outage' }), [], at, deadline)).toBe(false);
    expect(submissionNeedsLateReason(approved(), [sub('v1', '2026-12-10T11:10:00.000Z')], at, deadline)).toBe(false);
    expect(submissionNeedsLateReason(approved(), [], at, null)).toBe(false);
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
