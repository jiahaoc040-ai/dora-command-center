/**
 * Responses of the read-only MCP tools (rovo:mcp module dora-mcp): pure
 * builders over what the handlers in src/mcp/tools.ts read from KVS. They
 * change nothing. Authorization (BROWSE_PROJECTS of the caller) is done by the
 * handlers before anything is read.
 */
import { verifyVersion, type VerifyOutcome } from './certificate';
import { caseDeadlines } from './submission';
import { deadlinesJson, type DeadlinesJson, type ReportingCalendarConfig } from './deadlines';
import { MAJOR_CRITERIA, panelState, type RegulatoryCase } from './regulatoryCase';
import {
  askWhom,
  fieldOf,
  fieldsFor,
  isFactOnly,
  versionLabel,
  type ReportKind,
  type ReportStatus,
  type ReportVersion,
  type VersionKinds,
} from './reportFields';
import { mentions } from './reportRules';
import { firstSubmission, nextReport, submissionFor, type ReportStage } from './submission';
import { actionError, type ActionError } from './agentContext';

const REPORT_KINDS: ReadonlyArray<ReportKind> = ['initial', 'intermediate'];

const kindsOf = (versions: ReadonlyArray<ReportVersion>): VersionKinds =>
  Object.fromEntries(versions.map((v) => [v.versionId, v.kind]));

const caseNotOpen = (issueKey: string) =>
  actionError('CASE_NOT_OPEN', `No regulatory case is open for ${issueKey}. Open one in the DORA Command Center panel on the issue.`);

// ---------------------------------------------------------------------------
// get-case-status
// ---------------------------------------------------------------------------

export interface ReportStatusSummary {
  /** Newest version of the kind. */
  latest: { versionId: string; label: string; status: ReportStatus; createdAt: string; approvedAt?: string } | null;
  /** Newest approved version of the kind. */
  latestApproved: { versionId: string; label: string; approvedAt: string } | null;
  /** First submission of the kind to the regulator. */
  submitted: { versionId: string; regulatorReference: string; submittedAt: string } | null;
}

export interface CaseStatus {
  ok: true;
  issueKey: string;
  /** open: not classified as major yet; classified: deadlines run. */
  state: 'open' | 'classified';
  entityIncidentCode: string;
  entity: RegulatoryCase['entity'];
  awarenessAt: string;
  classifiedMajorAt: string | null;
  classificationCriteria: Array<{ id: string; label: string }>;
  /** Deadlines in force, with the Art. 5(4) weekend / bank holiday adjustments; null until classified. */
  deadlines: DeadlinesJson | null;
  /** The report due next. */
  stage: ReportStage;
  reports: Record<ReportKind, ReportStatusSummary>;
}

/** versions: every stored version of the case, oldest first. */
export function buildCaseStatus(
  issueKey: string,
  c: RegulatoryCase | null,
  versions: ReadonlyArray<ReportVersion>,
  calendar: ReportingCalendarConfig,
): CaseStatus | ActionError {
  if (!c) return caseNotOpen(issueKey);
  const kinds = kindsOf(versions);
  const label = (v: ReportVersion) => versionLabel(v, kinds);
  const d = c.classifiedMajorAt ? caseDeadlines(c, calendar) : null;
  const summary = (kind: ReportKind): ReportStatusSummary => {
    const ofKind = versions.filter((v) => v.kind === kind);
    const latest = ofKind.at(-1);
    const approved = ofKind.filter((v) => v.status === 'approved').at(-1);
    const submitted = firstSubmission(c.submissions, kind);
    return {
      latest: latest
        ? {
            versionId: latest.versionId,
            label: label(latest),
            status: latest.status,
            createdAt: latest.createdAt,
            ...(latest.approvedAt ? { approvedAt: latest.approvedAt } : {}),
          }
        : null,
      latestApproved: approved ? { versionId: approved.versionId, label: label(approved), approvedAt: approved.approvedAt ?? '' } : null,
      submitted: submitted
        ? { versionId: submitted.versionId, regulatorReference: submitted.regulatorReference, submittedAt: submitted.submittedAt }
        : null,
    };
  };
  return {
    ok: true,
    issueKey,
    state: panelState(c) === 'classified' ? 'classified' : 'open',
    entityIncidentCode: c.entityIncidentCode,
    entity: c.entity,
    awarenessAt: c.awarenessAt,
    classifiedMajorAt: c.classifiedMajorAt ?? null,
    classificationCriteria: (c.classification?.criteria ?? []).map((id) => ({
      id,
      label: MAJOR_CRITERIA.find((m) => m.id === id)?.label ?? id,
    })),
    deadlines: d ? deadlinesJson(d, calendar.timeZone) : null,
    stage: nextReport(c.submissions),
    reports: { initial: summary('initial'), intermediate: summary('intermediate') },
  };
}

// ---------------------------------------------------------------------------
// get-missing-fields
// ---------------------------------------------------------------------------

export interface MissingField {
  /** "2.9 bcpActivated" */
  field: string;
  annex: string;
  label: string;
  /** Fact-only: verified only when the evidence states it; never inferred. */
  factOnly: boolean;
  /** Whom to ask (the agent prompt's table). */
  askWhom: string;
  /** The draft's missingInformation entries about the field. */
  missingInformation: string[];
}

export interface MissingFields {
  ok: true;
  issueKey: string;
  versionId: string;
  label: string;
  kind: ReportKind;
  status: ReportStatus;
  /** Fields with status unknown (not-applicable fields are not missing). */
  missingFields: MissingField[];
}

export function buildMissingFields(
  issueKey: string,
  c: RegulatoryCase | null,
  versions: ReadonlyArray<ReportVersion>,
): MissingFields | ActionError {
  if (!c) return caseNotOpen(issueKey);
  const latest = versions.at(-1);
  if (!latest) return actionError('NO_REPORT', `No report has been drafted for ${issueKey} yet.`);
  const body = latest.body;
  return {
    ok: true,
    issueKey,
    versionId: latest.versionId,
    label: versionLabel(latest, kindsOf(versions)),
    kind: latest.kind,
    status: latest.status,
    missingFields: fieldsFor(latest.kind)
      .filter((f) => fieldOf(body, f.key).status === 'unknown')
      .map((f) => ({
        field: `${f.annex} ${f.key}`,
        annex: f.annex,
        label: f.label,
        factOnly: isFactOnly(f),
        askWhom: askWhom(f.annex),
        missingInformation: body.missingInformation.filter((m) => mentions(m, f)),
      })),
  };
}

// ---------------------------------------------------------------------------
// get-report-certificate
// ---------------------------------------------------------------------------

export interface Certificate {
  versionId: string;
  label: string;
  kind: ReportKind;
  approvedBy: string;
  approvedAt: string;
  hash: string | null;
  prevHash: string | null;
  lateSubmissionReason?: string;
  submission: {
    regulatorReference: string;
    submittedAt: string;
    submittedBy: string;
    submissionHash: string;
    lateSubmissionReason?: string;
  } | null;
  /** Recomputed now from the stored version (and submission record). */
  verification: VerifyOutcome;
}

export interface Certificates {
  ok: true;
  issueKey: string;
  kind: ReportKind | null;
  /** Approved versions, oldest first. */
  certificates: Certificate[];
}

export function buildCertificates(
  issueKey: string,
  c: RegulatoryCase | null,
  versions: ReadonlyArray<ReportVersion>,
  kind?: unknown,
): Certificates | ActionError {
  if (kind !== undefined && kind !== null && kind !== '' && !REPORT_KINDS.includes(kind as ReportKind)) {
    return actionError('INVALID_INPUT', `kind must be "initial" or "intermediate", not ${JSON.stringify(kind)}.`);
  }
  const only = (kind || null) as ReportKind | null;
  if (!c) return caseNotOpen(issueKey);
  const kinds = kindsOf(versions);
  const certificates: Certificate[] = [];
  // The hash chain runs across kinds: prevHash is the hash of the previous approved version of any kind.
  let previousHash: string | null = null;
  for (const v of versions) {
    if (v.status !== 'approved') continue;
    const expectedPrev = previousHash;
    previousHash = v.hash ?? null;
    if (only && v.kind !== only) continue;
    const s = submissionFor(c.submissions, v.versionId);
    certificates.push({
      versionId: v.versionId,
      label: versionLabel(v, kinds),
      kind: v.kind,
      approvedBy: v.approvedBy ?? '',
      approvedAt: v.approvedAt ?? '',
      hash: v.hash ?? null,
      prevHash: v.prevHash ?? null,
      ...(v.lateSubmissionReason ? { lateSubmissionReason: v.lateSubmissionReason } : {}),
      submission: s
        ? {
            regulatorReference: s.regulatorReference,
            submittedAt: s.submittedAt,
            submittedBy: s.submittedBy,
            submissionHash: s.submissionHash,
            ...(s.lateSubmissionReason ? { lateSubmissionReason: s.lateSubmissionReason } : {}),
          }
        : null,
      verification: verifyVersion(v, expectedPrev, s),
    });
  }
  return { ok: true, issueKey, kind: only, certificates };
}
