/**
 * The audit comments the app posts on the incident when a report version is
 * approved or recorded as submitted (as the acting user, so the author does
 * not tell them apart; the fixed wording does). The evidence collector leaves
 * them out: they record the app's own actions, not the incident.
 */

export interface AuditCommentParts {
  /** versionLabel(), e.g. "Initial notification v1". */
  label: string;
  versionId: string;
  /** Display name of the approver or submitter. */
  name: string;
  /** formatDualIso() of the approval or submission time. */
  at: string;
}

export const approvalCommentText = (p: AuditCommentParts & { hash: string | undefined }): string =>
  `DORA ${p.label} (version id ${p.versionId}) approved by ${p.name} at ${p.at}. SHA-256: ${p.hash}`;

export const submissionCommentText = (
  p: AuditCommentParts & { regulatorReference: string; submissionHash: string },
): string =>
  `DORA ${p.label} (version id ${p.versionId}) submitted to the regulator by ${p.name} at ${p.at}. ` +
  `Reference: ${p.regulatorReference}. Submission hash: ${p.submissionHash}`;

const AUDIT_COMMENT = /^DORA .+? \(version id [^)\s]+\) (?:approved by|submitted to the regulator by) .+ at /;

/** Whether a comment's text is one of the app's approval or submission audit comments. */
export const isAuditComment = (text: string): boolean => AUDIT_COMMENT.test(text.trim());
