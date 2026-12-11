/**
 * Approval certificate: canonical JSON and SHA-256 over
 * { body, approvedBy, approvedAt, prevHash, lateSubmissionReason? }, chained
 * per case through prevHash. lateSubmissionReason is omitted when absent, so
 * on-time approvals hash exactly as before. Server-side only (node:crypto).
 */
import { createHash } from 'node:crypto';
import type { ReportBody, ReportVersion } from './reportFields';
import { submissionKind, type Submission, type SubmissionContent } from './submission';

/**
 * JSON with object keys sorted recursively (UTF-16 code unit order) and no
 * whitespace, so equal content always gives the same string. Follows
 * JSON.stringify for everything else: undefined object members are dropped,
 * undefined array items become null.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('Non-finite number in canonical JSON');
    if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
      throw new TypeError(`Unsupported type in canonical JSON: ${typeof value}`);
    }
    return value === undefined ? 'null' : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const members = Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${members.join(',')}}`;
}

export const sha256Hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

export interface CertificateInput {
  body: ReportBody;
  approvedBy: string;
  approvedAt: string;
  prevHash: string | null;
  lateSubmissionReason?: string;
}

export const certificateHash = (input: CertificateInput): string => sha256Hex(canonicalJson(input));

/** One hash per body field plus approvedBy / approvedAt / prevHash. */
export function certificateFieldHashes(input: CertificateInput): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.body)) out[`body.${k}`] = sha256Hex(canonicalJson(v));
  out.approvedBy = sha256Hex(canonicalJson(input.approvedBy));
  out.approvedAt = sha256Hex(canonicalJson(input.approvedAt));
  out.prevHash = sha256Hex(canonicalJson(input.prevHash));
  if (input.lateSubmissionReason !== undefined) {
    out.lateSubmissionReason = sha256Hex(canonicalJson(input.lateSubmissionReason));
  }
  return out;
}

/** The approved version of a draft. The caller has checked the four-eyes rule. */
export function approveVersion(
  draft: ReportVersion,
  approvedBy: string,
  approvedAt: string,
  prevHash: string | null,
  lateSubmissionReason?: string,
): ReportVersion {
  const reason = lateSubmissionReason?.trim() || undefined;
  const input: CertificateInput = { body: draft.body, approvedBy, approvedAt, prevHash, lateSubmissionReason: reason };
  return {
    ...draft,
    status: 'approved',
    approvedBy,
    approvedAt,
    prevHash,
    ...(reason ? { lateSubmissionReason: reason } : {}),
    hash: certificateHash(input),
    fieldHashes: certificateFieldHashes(input),
  };
}

/**
 * submissionHash = SHA-256(canonicalJSON({ versionId, versionHash,
 * regulatorReference, submittedAt, submittedBy, lateSubmissionReason?, kind? }));
 * the optional keys are left out when absent, so records from before they
 * existed hash as before.
 */
export const submissionHash = (c: SubmissionContent): string =>
  sha256Hex(
    canonicalJson({
      versionId: c.versionId,
      versionHash: c.versionHash,
      regulatorReference: c.regulatorReference,
      submittedAt: c.submittedAt,
      submittedBy: c.submittedBy,
      ...(c.lateSubmissionReason !== undefined ? { lateSubmissionReason: c.lateSubmissionReason } : {}),
      ...(c.kind !== undefined ? { kind: c.kind } : {}),
    }),
  );

export const createSubmission = (c: SubmissionContent): Submission => ({ ...c, submissionHash: submissionHash(c) });

export interface SubmissionVerifyOutcome {
  verified: boolean;
  storedHash: string;
  computedHash: string;
  /** Whether the submission still names the version's stored hash and report kind. */
  versionHashMatches: boolean;
}

/** Recomputes a stored submission's hash and checks it still points at the version's hash. */
export function verifySubmission(s: Submission, v: ReportVersion): SubmissionVerifyOutcome {
  const computedHash = submissionHash(s);
  const versionHashMatches =
    s.versionId === v.versionId && s.versionHash === (v.hash ?? null) && submissionKind(s) === v.kind;
  return { verified: computedHash === s.submissionHash && versionHashMatches, storedHash: s.submissionHash, computedHash, versionHashMatches };
}

export interface VerifyOutcome {
  /** The approval hash and chain; a recorded submission must verify too. */
  verified: boolean;
  storedHash: string | null;
  computedHash: string;
  /** Parts whose hash differs from the one recorded at approval. */
  mismatchedFields: string[];
  /** Whether prevHash still equals the stored hash of the previous approved version. */
  prevHashMatches: boolean;
  /** Present when the version is recorded as submitted. */
  submission?: SubmissionVerifyOutcome;
}

/**
 * Recomputes the hash of an approved version as read back from storage.
 * expectedPrevHash: the stored hash of the previous approved version (null if none).
 */
export function verifyVersion(v: ReportVersion, expectedPrevHash: string | null, submission?: Submission | null): VerifyOutcome {
  const input: CertificateInput = {
    body: v.body,
    approvedBy: v.approvedBy ?? '',
    approvedAt: v.approvedAt ?? '',
    prevHash: v.prevHash ?? null,
    lateSubmissionReason: v.lateSubmissionReason,
  };
  const computedHash = certificateHash(input);
  const now = certificateFieldHashes(input);
  const then = v.fieldHashes ?? {};
  const mismatchedFields = v.fieldHashes
    ? [...new Set([...Object.keys(then), ...Object.keys(now)])].filter((k) => then[k] !== now[k]).sort()
    : [];
  const prevHashMatches = (v.prevHash ?? null) === expectedPrevHash;
  const storedHash = v.hash ?? null;
  const sub = submission ? verifySubmission(submission, v) : undefined;
  return {
    verified: storedHash === computedHash && prevHashMatches && (sub?.verified ?? true),
    storedHash,
    computedHash,
    mismatchedFields,
    prevHashMatches,
    ...(sub ? { submission: sub } : {}),
  };
}
