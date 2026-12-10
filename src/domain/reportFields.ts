/**
 * Report types and Annex I field labels, without zod, so the panel bundle can
 * import them. Schema and validation live in report.ts.
 */
export type FieldStatus = 'verified' | 'inferred' | 'unknown';

export interface ReportField<T = string> {
  value: T | null;
  evidenceIds: string[];
  status: FieldStatus;
  note?: string;
}

export interface InitialNotification {
  kind: 'initial';
  incidentReferenceCode: ReportField; // 2.1
  detectedAt: ReportField; // 2.2
  classifiedMajorAt: ReportField; // 2.3
  description: ReportField; // 2.4
  classificationCriteria: ReportField<string[]>; // 2.5
  geographicalSpread: ReportField<string[]>; // 2.6
  discovery: ReportField; // 2.7
  originatesFromThirdParty: ReportField<boolean>; // 2.8
  bcpActivated: ReportField<boolean>; // 2.9
  otherInformation: ReportField; // 2.10
  missingInformation: string[];
}

export type ReportFieldKey = Exclude<keyof InitialNotification, 'kind' | 'missingInformation'>;

export type DraftedBy = 'rovo-agent' | 'skeleton-generator';

export type ReportStatus = 'draft' | 'approved' | 'changes-requested';

export interface ReportReview {
  /** accountId of the reviewer, from resolver context. */
  reviewer: string;
  reason: string;
  reviewedAt: string;
}

export interface ReportVersion {
  versionId: string;
  kind: 'initial';
  body: InitialNotification;
  status: ReportStatus;
  draftedBy: DraftedBy;
  /** accountId from the invocation context (the user who triggered the draft). */
  createdBy?: string;
  /** Rovo drafts: accountId of the user who called save-report-draft (context, never input). */
  requestedBy?: string;
  createdAt: string;
  /** Set on approval. */
  approvedBy?: string;
  approvedAt?: string;
  /** SHA-256 (hex) of canonicalJSON({ body, approvedBy, approvedAt, prevHash }); set on approval. */
  hash?: string;
  /** Hash of the case's previous approved version; null for the first. Set on approval. */
  prevHash: string | null;
  /** Reason for late submission, required when approved after the initial deadline; part of the hash. */
  lateSubmissionReason?: string;
  /** Per-part hashes at approval, to name the parts that changed when verification fails. */
  fieldHashes?: Record<string, string>;
  /** Set by Request changes. */
  review?: ReportReview;
}

/** Who asked for the draft: the four-eyes rule forbids this person from approving it. */
export const requesterOf = (v: Pick<ReportVersion, 'requestedBy' | 'createdBy'>): string | undefined =>
  v.requestedBy ?? v.createdBy;

/** Counts for the agent's closing summary, the panel and the approval check. */
export function statusCounts(body: InitialNotification): Record<FieldStatus, number> {
  const counts: Record<FieldStatus, number> = { verified: 0, inferred: 0, unknown: 0 };
  for (const { key } of REPORT_FIELDS) counts[(body[key] as ReportField<unknown>).status]++;
  return counts;
}

/** Display order, labels and Annex I references. */
export const REPORT_FIELDS: ReadonlyArray<{ key: ReportFieldKey; label: string; annex: string }> = [
  { key: 'incidentReferenceCode', label: 'Incident reference code', annex: '2.1' },
  { key: 'detectedAt', label: 'Date and time of detection', annex: '2.2' },
  { key: 'classifiedMajorAt', label: 'Date and time of classification as major', annex: '2.3' },
  { key: 'description', label: 'Description of the incident', annex: '2.4' },
  { key: 'classificationCriteria', label: 'Classification criteria triggering the report', annex: '2.5' },
  { key: 'geographicalSpread', label: 'Member States affected', annex: '2.6' },
  { key: 'discovery', label: 'How the incident was discovered', annex: '2.7' },
  { key: 'originatesFromThirdParty', label: 'Originates from a third-party provider', annex: '2.8' },
  { key: 'bcpActivated', label: 'Business continuity plan activated', annex: '2.9' },
  { key: 'otherInformation', label: 'Other information', annex: '2.10' },
];

