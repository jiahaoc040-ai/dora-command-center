import { describe, expect, it } from 'vitest';
import {
  checkApproval,
  checkLateReason,
  checkRequestChanges,
  FOUR_EYES_MESSAGE,
  isLateSubmission,
  LATE_REASON_MIN,
  requestChangesVersion,
} from './approval';
import type { InitialNotification, ReportVersion } from './reportFields';

const unknown = { value: null, evidenceIds: [], status: 'unknown' as const };
const verified = (value: string) => ({ value, evidenceIds: ['E1'], status: 'verified' as const });
const body = (unknownCount: number): InitialNotification => {
  const optional = ['geographicalSpread', 'discovery', 'originatesFromThirdParty', 'bcpActivated', 'otherInformation'] as const;
  const b: Record<string, unknown> = {
    kind: 'initial',
    incidentReferenceCode: verified('NB-1'),
    detectedAt: verified('t'),
    classifiedMajorAt: verified('t'),
    description: verified('d'),
    classificationCriteria: { value: ['critical-services'], evidenceIds: [], status: 'verified' },
    missingInformation: [],
  };
  optional.forEach((k, i) => {
    b[k] = i < unknownCount ? unknown : k === 'geographicalSpread' ? { value: ['DE'], evidenceIds: ['E1'], status: 'verified' } : verified('x');
  });
  return b as unknown as InitialNotification;
};
const version = (over: Partial<ReportVersion> = {}): ReportVersion => ({
  versionId: 'v2',
  kind: 'initial',
  body: body(0),
  status: 'draft',
  draftedBy: 'rovo-agent',
  createdBy: 'acc-requester',
  requestedBy: 'acc-requester',
  createdAt: '2026-12-10T10:30:00.000Z',
  prevHash: null,
  ...over,
});
const approve = (v: ReportVersion, approverId: string | undefined, acknowledgedUnknown: unknown = 0, latest = 'v2') =>
  checkApproval({ version: v, latestVersionId: latest, approverId, acknowledgedUnknown });

describe('four-eyes rule', () => {
  it('the requester of a Rovo draft cannot approve it', () => {
    expect(approve(version(), 'acc-requester')).toEqual({ ok: false, error: FOUR_EYES_MESSAGE });
    expect(FOUR_EYES_MESSAGE).toBe('Four-eyes rule: the person who requested this draft cannot approve it.');
  });

  it('requestedBy wins over createdBy', () => {
    expect(approve(version({ createdBy: 'acc-other', requestedBy: 'acc-requester' }), 'acc-requester')).toMatchObject({
      ok: false,
      error: FOUR_EYES_MESSAGE,
    });
  });

  it('the trigger of a skeleton cannot approve it', () => {
    const skeleton = version({ draftedBy: 'skeleton-generator', requestedBy: undefined, createdBy: 'acc-trigger' });
    expect(approve(skeleton, 'acc-trigger')).toMatchObject({ ok: false, error: FOUR_EYES_MESSAGE });
    expect(approve(skeleton, 'acc-approver')).toEqual({ ok: true });
  });

  it('another person can approve', () => {
    expect(approve(version(), 'acc-approver')).toEqual({ ok: true });
  });

  it('fails closed without a recorded requester or approver', () => {
    expect(approve(version({ createdBy: undefined, requestedBy: undefined }), 'acc-approver').ok).toBe(false);
    expect(approve(version(), undefined).ok).toBe(false);
  });
});

describe('unknown fields acknowledgement', () => {
  it('requires acknowledging exactly N unknown fields', () => {
    const v = version({ body: body(3) });
    expect(approve(v, 'acc-approver', 0)).toEqual({
      ok: false,
      error: 'Acknowledge that 3 fields are unknown and will be reported later before approving.',
    });
    expect(approve(v, 'acc-approver', true).ok).toBe(false);
    expect(approve(v, 'acc-approver', 2).ok).toBe(false);
    expect(approve(v, 'acc-approver', 3)).toEqual({ ok: true });
  });
});

describe('only the latest draft can be reviewed', () => {
  it('approved and changes-requested versions are immutable', () => {
    expect(approve(version({ status: 'approved' }), 'acc-approver')).toEqual({
      ok: false,
      error: 'Version v2 is approved and cannot be changed.',
    });
    expect(checkRequestChanges(version({ status: 'approved' }), 'v2', 'fix').ok).toBe(false);
    expect(checkRequestChanges(version({ status: 'changes-requested' }), 'v2', 'fix').ok).toBe(false);
  });

  it('an older version cannot be reviewed', () => {
    expect(approve(version(), 'acc-approver', 0, 'v3')).toEqual({
      ok: false,
      error: 'Only the latest version (v3) can be reviewed.',
    });
  });
});

describe('request changes', () => {
  it('needs a reason', () => {
    expect(checkRequestChanges(version(), 'v2', '  ')).toEqual({ ok: false, error: 'A reason is required to request changes.' });
    expect(checkRequestChanges(version(), 'v2', 'x'.repeat(2001)).ok).toBe(false);
    expect(checkRequestChanges(version(), 'v2', 'Add the affected Member States')).toEqual({ ok: true });
  });

  it('records reviewer, reason and time; the requester may also send it back', () => {
    const r = requestChangesVersion(version(), 'acc-requester', ' Add Member States ', '2026-12-10T11:00:00.000Z');
    expect(r.status).toBe('changes-requested');
    expect(r.review).toEqual({ reviewer: 'acc-requester', reason: 'Add Member States', reviewedAt: '2026-12-10T11:00:00.000Z' });
  });
});

describe('late submission (Delegated Regulation 2025/301 Art 5(3))', () => {
  const deadline = new Date('2026-12-10T14:40:00Z');

  it('late only when the first approval comes after the initial deadline', () => {
    expect(isLateSubmission(deadline, new Date('2026-12-10T14:40:00Z'), false)).toBe(false);
    expect(isLateSubmission(deadline, new Date('2026-12-10T14:40:01Z'), false)).toBe(true);
    expect(isLateSubmission(deadline, new Date('2026-12-11T09:00:00Z'), true)).toBe(false);
  });

  it('a reason of at least 20 characters (trimmed) is required when late', () => {
    expect(LATE_REASON_MIN).toBe(20);
    expect(checkLateReason(false, undefined)).toEqual({ ok: true });
    expect(checkLateReason(true, undefined).ok).toBe(false);
    expect(checkLateReason(true, 'x'.repeat(19)).ok).toBe(false);
    expect(checkLateReason(true, `   ${'x'.repeat(19)}   `).ok).toBe(false);
    expect(checkLateReason(true, 'x'.repeat(20))).toEqual({ ok: true });
    expect(checkLateReason(true, 'x'.repeat(2001)).ok).toBe(false);
    expect(checkLateReason(true, 42).ok).toBe(false);
  });

  it('checkApproval applies the late rule after the four-eyes rule', () => {
    const base = { version: version(), latestVersionId: 'v2', approverId: 'acc-approver', acknowledgedUnknown: 0 };
    expect(checkApproval({ ...base, late: true })).toMatchObject({ ok: false, error: expect.stringMatching(/reason for late submission/) });
    expect(checkApproval({ ...base, late: true, lateReason: 'Rollback took priority over reporting.' })).toEqual({ ok: true });
    expect(checkApproval({ ...base, late: false })).toEqual({ ok: true });
    expect(checkApproval({ ...base, approverId: 'acc-requester', late: true, lateReason: 'Rollback took priority over reporting.' })).toMatchObject({ error: FOUR_EYES_MESSAGE });
  });
});
