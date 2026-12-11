/**
 * Submission of an approved report (initial notification or intermediate
 * report) to the regulator (pure, no node:crypto: the panel uses the same
 * rules). The hash is computed in certificate.ts.
 */
import { checkLateReason } from './approval';
import { computeDeadlines, reportingCalendar, type DeadlineResult, type ReportingCalendarConfig } from './deadlines';
import { parseJiraDateTime } from './jiraDate';
import { REPORT_KIND_LABEL, type ReportKind, type ReportVersion } from './reportFields';
import type { RegulatoryCase } from './regulatoryCase';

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
  /**
   * Kind of the submitted report. Absent on records from before intermediate
   * reports, which are initial notifications; part of the hash only when present.
   */
  kind?: ReportKind;
}

export interface Submission extends SubmissionContent {
  submissionHash: string;
}

export const REGULATOR_REFERENCE_MAX = 200;
export const REGULATOR_REFERENCE_REQUIRED_MESSAGE = 'The regulator reference is required.';
const MINUTE_MS = 60_000;
const minuteOf = (d: Date): number => Math.floor(d.getTime() / MINUTE_MS);

/**
 * Default submission time in the form: the later of now and the approval time,
 * rounded up to the whole minute, so it is never before the approval.
 */
export function defaultSubmissionTime(now: Date, approvedAt?: string): Date {
  const approved = approvedAt ? Date.parse(approvedAt) : NaN;
  const t = Number.isFinite(approved) ? Math.max(now.getTime(), approved) : now.getTime();
  return new Date(Math.ceil(t / MINUTE_MS) * MINUTE_MS);
}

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
  /** Deadline of the version's report kind (null when the case timestamps cannot be parsed). */
  deadline: Date | null;
  lateReason?: unknown;
}

/**
 * A reason must be given at submission when this is the first submission of
 * the report kind, it is after that kind's deadline, and the approved version
 * has no reason from approval (an approval reason is reused, not asked for again).
 */
export function submissionNeedsLateReason(
  version: Pick<ReportVersion, 'lateSubmissionReason' | 'kind'>,
  existing: Submission[] | undefined,
  submittedAt: Date,
  deadline: Date | null,
): boolean {
  return (
    submissionsOfKind(existing, version.kind).length === 0 &&
    !!deadline &&
    submittedAt.getTime() > deadline.getTime() &&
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
  // Minute precision (the form has no seconds): the approval minute itself is not before the approval.
  if (minuteOf(at) < minuteOf(new Date(v.approvedAt))) {
    return { ok: false, error: 'The submission time cannot be before the approval time.' };
  }
  if (at.getTime() > r.now.getTime() + SUBMISSION_SKEW_MS) {
    return { ok: false, error: 'The submission time cannot be in the future.' };
  }
  const needsReason = submissionNeedsLateReason(v, r.existing, at, r.deadline);
  const reason = checkLateReason(needsReason, r.lateReason, REPORT_KIND_LABEL[v.kind]);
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
      kind: v.kind,
    },
  };
}

/** Kind of a submitted report; records without a kind are initial notifications. */
export const submissionKind = (s: Pick<SubmissionContent, 'kind'>): ReportKind => s.kind ?? 'initial';

export const submissionsOfKind = (submissions: Submission[] | undefined, kind: ReportKind): Submission[] =>
  (submissions ?? []).filter((s) => submissionKind(s) === kind);

const time = (s: Submission) => new Date(s.submittedAt).getTime();

/** The earliest submission (of `kind`, when given), or null. The first initial one is the initial notification's actual submission. */
export function firstSubmission(submissions: Submission[] | undefined, kind?: ReportKind): Submission | null {
  const list = kind ? submissionsOfKind(submissions, kind) : (submissions ?? []);
  return list.reduce<Submission | null>((first, s) => (!first || time(s) < time(first) ? s : first), null);
}

/** The latest submission of `kind`, or null. */
export function latestSubmission(submissions: Submission[] | undefined, kind: ReportKind): Submission | null {
  return submissionsOfKind(submissions, kind).reduce<Submission | null>(
    (latest, s) => (!latest || time(s) >= time(latest) ? s : latest),
    null,
  );
}

export const submissionFor = (submissions: Submission[] | undefined, versionId: string): Submission | null =>
  (submissions ?? []).find((s) => s.versionId === versionId) ?? null;

/** Deadline of a report kind. */
export const deadlineFor = (kind: ReportKind, d: DeadlineResult): Date =>
  kind === 'intermediate' ? d.intermediateDeadline : d.initialDeadline;

/**
 * The case's deadlines: intermediate from the first initial submission + 72h,
 * final from the latest intermediate submission + 1 month, once recorded;
 * extended under Art. 5(4) of Delegated Regulation (EU) 2025/301 per the
 * calendar and the case's entity type (Art. 5(5)).
 * Null when the case timestamps cannot be parsed.
 */
export function caseDeadlines(
  c: Pick<RegulatoryCase, 'awarenessAt' | 'classifiedMajorAt' | 'submissions' | 'entity'>,
  calendar: ReportingCalendarConfig,
): DeadlineResult | null {
  const awarenessAt = parseJiraDateTime(c.awarenessAt);
  const classifiedMajorAt = parseJiraDateTime(c.classifiedMajorAt);
  if (!awarenessAt || !classifiedMajorAt) return null;
  const initial = firstSubmission(c.submissions, 'initial');
  const intermediate = latestSubmission(c.submissions, 'intermediate');
  return computeDeadlines({
    awarenessAt,
    classifiedMajorAt,
    ...(initial ? { initialSubmittedAt: new Date(initial.submittedAt) } : {}),
    ...(intermediate ? { latestIntermediateSubmittedAt: new Date(intermediate.submittedAt) } : {}),
  }, reportingCalendar(calendar, c.entity.type));
}

export type ReportStage = 'initial' | 'intermediate' | 'final';

/** The next report due: initial until one is submitted, then intermediate, then final. */
export function nextReport(submissions: Submission[] | undefined): ReportStage {
  if (submissionsOfKind(submissions, 'initial').length === 0) return 'initial';
  if (submissionsOfKind(submissions, 'intermediate').length === 0) return 'intermediate';
  return 'final';
}

/** The kind a new draft gets: intermediate once the initial notification is submitted (final is not implemented). */
export const draftKind = (submissions: Submission[] | undefined): ReportKind =>
  submissionsOfKind(submissions, 'initial').length > 0 ? 'intermediate' : 'initial';

/**
 * Submitted late: the first submission of its kind happened after that
 * kind's deadline. A later submission (a corrected version) is not late.
 */
export function isSubmittedLate(s: Submission, all: Submission[] | undefined, deadlines: DeadlineResult | null): boolean {
  if (!deadlines) return false;
  const kind = submissionKind(s);
  return (
    firstSubmission(all, kind)?.versionId === s.versionId &&
    new Date(s.submittedAt).getTime() > deadlineFor(kind, deadlines).getTime()
  );
}

export const REPORT_STAGES: ReadonlyArray<{ id: ReportStage; label: string }> = [
  { id: 'initial', label: 'Initial' },
  { id: 'intermediate', label: 'Intermediate' },
  { id: 'final', label: 'Final' },
];

/** Stages before `next` are visited (submitted), `next` is current, the rest unvisited. */
export function stageProgress(next: ReportStage): Array<{ id: ReportStage; label: string; status: 'visited' | 'current' | 'unvisited' }> {
  const at = REPORT_STAGES.findIndex((s) => s.id === next);
  return REPORT_STAGES.map((s, i) => ({ ...s, status: i < at ? 'visited' : i === at ? 'current' : 'unvisited' }));
}
