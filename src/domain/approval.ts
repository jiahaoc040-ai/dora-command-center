/**
 * Review rules for report versions (pure). Enforced by the resolvers; the
 * panel uses the same messages.
 */
import { REPORT_KIND_LABEL, requesterOf, statusCounts, type ReportReview, type ReportVersion } from './reportFields';

export const FOUR_EYES_MESSAGE = 'Four-eyes rule: the person who requested this draft cannot approve it.';
export const REVIEW_REASON_MAX = 2000;
/** Returned with errorCode FORBIDDEN when the caller lacks EDIT_ISSUES on the incident. */
export const EDIT_PERMISSION_MESSAGE = 'You need Edit issue permission to approve or submit regulatory reports.';
/** Minimum length of the reason for late submission (Delegated Regulation (EU) 2025/301 Art 5(3)). */
export const LATE_REASON_MIN = 20;

/**
 * An approval is a late submission when it happens after the deadline of its
 * report kind and no earlier version of that kind was approved (approving a
 * correction after the first submission is not a late submission).
 */
export function isLateSubmission(deadline: Date, approvedAt: Date, hasEarlierApproval: boolean): boolean {
  return !hasEarlierApproval && approvedAt.getTime() > deadline.getTime();
}

/** `report`: which report is overdue, for the message. */
export function checkLateReason(late: boolean, reason: unknown, report = 'initial notification'): Check {
  if (!late) return { ok: true };
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text.length < LATE_REASON_MIN) {
    return {
      ok: false,
      error: `The ${report} is overdue: a reason for late submission of at least ${LATE_REASON_MIN} characters is required.`,
    };
  }
  if (text.length > REVIEW_REASON_MAX) {
    return { ok: false, error: `The reason for late submission is too long (max ${REVIEW_REASON_MAX} characters).` };
  }
  return { ok: true };
}

type Check = { ok: true } | { ok: false; error: string };

/** Only the newest version, and only while it is a draft, can be approved or sent back. */
export function checkReviewable(v: ReportVersion, latestVersionId: string | undefined): Check {
  if (v.versionId !== latestVersionId) {
    return { ok: false, error: `Only the latest version (${latestVersionId ?? 'none'}) can be reviewed.` };
  }
  if (v.status !== 'draft') {
    return { ok: false, error: `Version ${v.versionId} is ${v.status} and cannot be changed.` };
  }
  return { ok: true };
}

export interface ApprovalRequest {
  version: ReportVersion;
  latestVersionId: string | undefined;
  /** From resolver context. */
  approverId: string | undefined;
  /** The number of unknown fields the approver acknowledged in the panel. */
  acknowledgedUnknown: unknown;
  /** Whether this approval is a late submission (isLateSubmission). */
  late?: boolean;
  lateReason?: unknown;
}

export function checkApproval(r: ApprovalRequest): Check {
  const reviewable = checkReviewable(r.version, r.latestVersionId);
  if (!reviewable.ok) return reviewable;
  if (!r.approverId) return { ok: false, error: 'The approver could not be identified.' };
  const requester = requesterOf(r.version);
  // Fail closed: without a recorded requester the rule cannot be checked.
  if (!requester) {
    return { ok: false, error: 'This draft has no recorded requester, so the four-eyes rule cannot be checked. Draft a new version.' };
  }
  if (requester === r.approverId) return { ok: false, error: FOUR_EYES_MESSAGE };
  const unknown = statusCounts(r.version.body).unknown;
  if (unknown > 0 && r.acknowledgedUnknown !== unknown) {
    return {
      ok: false,
      error: `Acknowledge that ${unknown} fields are unknown and will be reported later before approving.`,
    };
  }
  return checkLateReason(r.late === true, r.lateReason, REPORT_KIND_LABEL[r.version.kind]);
}

export function checkRequestChanges(v: ReportVersion, latestVersionId: string | undefined, reason: unknown): Check {
  const reviewable = checkReviewable(v, latestVersionId);
  if (!reviewable.ok) return reviewable;
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text === '') return { ok: false, error: 'A reason is required to request changes.' };
  if (text.length > REVIEW_REASON_MAX) {
    return { ok: false, error: `The reason is too long (max ${REVIEW_REASON_MAX} characters).` };
  }
  return { ok: true };
}

export function requestChangesVersion(v: ReportVersion, reviewer: string, reason: string, reviewedAt: string): ReportVersion {
  const review: ReportReview = { reviewer, reason: reason.trim(), reviewedAt };
  return { ...v, status: 'changes-requested', review };
}
