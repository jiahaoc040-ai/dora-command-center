/**
 * Submission of an approved initial notification to the regulator (pure, no
 * node:crypto: the panel uses the same rules). The hash is computed in
 * certificate.ts.
 */
import { checkLateReason } from './approval';
import { parseJiraDateTime } from './jiraDate';
import type { ReportVersion } from './reportFields';

/** What is hashed: SHA-256(canonicalJSON(SubmissionContent)). */
export interface SubmissionContent {
  versionId: string;
  /** hash of the approved version that was submitted. */
  versionHash: string;
  /** Reference the regulator gave the notification. */
  regulatorReference: string;
  /** ISO 8601 UTC. */
  submittedAt: string;
  /** accountId from the resolver context. */
  submittedBy: string;
  /**
   * Reason for late submission, required when the first submission is after
   * the initial deadline and the approval recorded no reason; part of the hash
   * only when present.
   */
  lateSubmissionReason?: string;
}

export interface Submission extends SubmissionContent {
  submissionHash: string;
}

export const REGULATOR_REFERENCE_MAX = 200;
export const REGULATOR_REFERENCE_REQUIRED_MESSAGE = 'The regulator reference is required.';
/** submittedAt may be at most this far in the future (clock skew). */
export const SUBMISSION_SKEW_MS = 5 * 60_000;

type Check<T> = { ok: true; value: T } | { ok: false; error: string };

export interface SubmissionRequest {
  version: ReportVersion;
  /** Whether version is the newest approved version of the case. */
  isNewestApproved: boolean;
  existing: Submission[];
  submitterId: string | undefined;
  regulatorReference: unknown;
  submittedAt: unknown;
  now: Date;
  /** Initial deadline of the case (null when its timestamps cannot be parsed). */
  initialDeadline: Date | null;
  lateReason?: unknown;
}

/**
 * A reason must be given at submission when this is the first submission, it
 * is after the initial deadline, and the approved version has no reason from
 * approval (an approval reason is reused, not asked for again).
 */
export function submissionNeedsLateReason(
  version: Pick<ReportVersion, 'lateSubmissionReason'>,
  existing: Submission[] | undefined,
  submittedAt: Date,
  initialDeadline: Date | null,
): boolean {
  return (
    (existing ?? []).length === 0 &&
    !!initialDeadline &&
    submittedAt.getTime() > initialDeadline.getTime() &&
    !version.lateSubmissionReason
  );
}

/**
 * Rules: the newest approved version, not yet submitted; a reference
 * (required, at most 200 characters); submittedAt a timestamp with a time
 * zone, not before approvedAt and not after now + 5 minutes. No four-eyes rule.
 */
export function checkSubmission(r: SubmissionRequest): Check<SubmissionContent> {
  const v = r.version;
  if (!r.submitterId) return { ok: false, error: 'The user could not be identified.' };
  if (v.status !== 'approved' || !v.hash || !v.approvedAt) {
    return { ok: false, error: `Version ${v.versionId} is not approved, so it cannot be submitted.` };
  }
  if (!r.isNewestApproved) return { ok: false, error: `Only the newest approved version can be submitted, not ${v.versionId}.` };
  if (r.existing.some((s) => s.versionId === v.versionId)) {
    return { ok: false, error: `Version ${v.versionId} is already recorded as submitted.` };
  }
  const reference = typeof r.regulatorReference === 'string' ? r.regulatorReference.trim() : '';
  if (reference === '') return { ok: false, error: REGULATOR_REFERENCE_REQUIRED_MESSAGE };
  if (reference.length > REGULATOR_REFERENCE_MAX) {
    return { ok: false, error: `The regulator reference must be at most ${REGULATOR_REFERENCE_MAX} characters.` };
  }
  const at = typeof r.submittedAt === 'string' ? parseJiraDateTime(r.submittedAt.trim()) : null;
  if (!at) return { ok: false, error: 'submittedAt must be a timestamp with a time zone.' };
  const approvedAt = new Date(v.approvedAt);
  if (at.getTime() < approvedAt.getTime()) {
    return { ok: false, error: 'The submission time cannot be before the approval time.' };
  }
  if (at.getTime() > r.now.getTime() + SUBMISSION_SKEW_MS) {
    return { ok: false, error: 'The submission time cannot be in the future.' };
  }
  const needsReason = submissionNeedsLateReason(v, r.existing, at, r.initialDeadline);
  const reason = checkLateReason(needsReason, r.lateReason);
  if (!reason.ok) return reason;
  return {
    ok: true,
    value: {
      versionId: v.versionId,
      versionHash: v.hash,
      regulatorReference: reference,
      submittedAt: at.toISOString(),
      submittedBy: r.submitterId,
      ...(needsReason ? { lateSubmissionReason: (r.lateReason as string).trim() } : {}),
    },
  };
}

/** The earliest submission (the initial notification's actual submission), or null. */
export function firstSubmission(submissions: Submission[] | undefined): Submission | null {
  return (submissions ?? []).reduce<Submission | null>(
    (first, s) => (!first || new Date(s.submittedAt).getTime() < new Date(first.submittedAt).getTime() ? s : first),
    null,
  );
}

export const submissionFor = (submissions: Submission[] | undefined, versionId: string): Submission | null =>
  (submissions ?? []).find((s) => s.versionId === versionId) ?? null;

/**
 * Submitted late: the first submission happened after the initial deadline.
 * A later submission (a corrected version) is not a late initial notification.
 */
export function isSubmittedLate(s: Submission, all: Submission[] | undefined, initialDeadline: Date | null): boolean {
  if (!initialDeadline) return false;
  return firstSubmission(all)?.versionId === s.versionId && new Date(s.submittedAt).getTime() > initialDeadline.getTime();
}
