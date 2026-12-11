/**
 * Pure helpers for the Rovo actions: which issue an invocation is about, and
 * what get-case-context returns. No Forge dependencies.
 */
import type { EvidenceRecord, EvidenceSource } from './evidence';
import { INTERMEDIATE_BACKEND_FIELDS } from './intermediateReport';
import { MAJOR_CRITERIA, panelState, type RegulatoryCase } from './regulatoryCase';
import { BACKEND_FIELDS } from './report';
import { fieldErrorText, type FieldError } from './reportRules';
import { notApplicableFields } from './reportFields';
import { caseDeadlines, firstSubmission, nextReport, type ReportStage } from './submission';

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

export type IssueKeySource = 'context' | 'input';

/**
 * The issue an action invocation is about. The Jira issue in payload.context
 * (set by the platform when Rovo is opened on an issue) wins; the LLM-supplied
 * issueKey input is only a fallback, and the caller must check the user's
 * permission on it before using it.
 */
export function resolveIssueKey(payload: unknown): { issueKey: string; source: IssueKeySource } | null {
  const p = (payload ?? {}) as { issueKey?: unknown; context?: { jira?: { issueKey?: unknown; url?: unknown } } };
  const jira = p.context?.jira;
  const fromContext = typeof jira?.issueKey === 'string' ? jira.issueKey.trim().toUpperCase() : undefined;
  if (fromContext && ISSUE_KEY.test(fromContext)) return { issueKey: fromContext, source: 'context' };
  if (typeof jira?.url === 'string') {
    const m = /\/browse\/([A-Z][A-Z0-9_]+-\d+)(?:[/?#]|$)/i.exec(jira.url);
    if (m) return { issueKey: m[1].toUpperCase(), source: 'context' };
  }
  const fromInput = typeof p.issueKey === 'string' ? p.issueKey.trim().toUpperCase() : undefined;
  if (fromInput && ISSUE_KEY.test(fromInput)) return { issueKey: fromInput, source: 'input' };
  return null;
}

export type CallerSource = 'myself' | 'context.principal' | 'context.accountId';

/**
 * Account id from the function context (the handler's second argument):
 * context.principal.accountId (Function arguments reference), then
 * context.accountId (Rovo action reference: "The context contains the user's
 * accountId"). Never the payload: inputs and payload.context can be shaped by
 * the model.
 */
export function contextAccountId(context: unknown): { accountId: string; source: CallerSource } | null {
  const c = (context ?? {}) as { principal?: { accountId?: unknown }; accountId?: unknown };
  const ok = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
  if (ok(c.principal?.accountId)) return { accountId: c.principal.accountId, source: 'context.principal' };
  if (ok(c.accountId)) return { accountId: c.accountId, source: 'context.accountId' };
  return null;
}

export type ActionErrorCode =
  | 'NO_ISSUE'
  | 'USER_UNKNOWN'
  | 'FORBIDDEN'
  | 'CASE_NOT_OPEN'
  | 'CASE_NOT_CLASSIFIED'
  | 'EVIDENCE_NOT_COLLECTED'
  | 'INITIAL_NOT_SUBMITTED'
  | 'SCHEMA_INVALID'
  | 'DUPLICATE_SAVE'
  | 'STORAGE_ERROR'
  | 'INTERNAL_ERROR';

export interface ActionError {
  ok: false;
  errorCode: ActionErrorCode;
  message: string;
}

export const actionError = (errorCode: ActionErrorCode, message: string): ActionError => ({ ok: false, errorCode, message });

/** A failed save-report-draft: every failure carries fieldErrors (empty when no field is at fault). */
export interface SaveError extends ActionError {
  fieldErrors: FieldError[];
}

const NOT_SAVED = 'Draft NOT saved.';
const DO_NOT_CLAIM = 'Do not claim the draft was saved.';

/**
 * The agent turns an action's result into its reply, so the message states
 * the outcome first: "Draft NOT saved. Fix: 2.9 bcpActivated: cannot be
 * inferred without a note. Do not claim the draft was saved."
 */
export function saveError(errorCode: ActionErrorCode, reason: string, fieldErrors: FieldError[] = []): SaveError {
  const detail = fieldErrors.length > 0 ? `Fix: ${fieldErrors.map(fieldErrorText).join('; ')}.` : reason.trim();
  return { ok: false, errorCode, message: `${NOT_SAVED} ${detail} ${DO_NOT_CLAIM}`, fieldErrors };
}

/** The last save-report-draft call of a user on an issue, for the duplicate check. */
export interface LastSave {
  hash: string;
  at: string;
}

export const DUPLICATE_WINDOW_MS = 60_000;

/** Same content (hash) from the same user within 60 seconds of the last recorded call. */
export const isDuplicateSave = (last: LastSave | null | undefined, hash: string, now: Date): boolean =>
  !!last && last.hash === hash && now.getTime() - Date.parse(last.at) < DUPLICATE_WINDOW_MS;

export const DUPLICATE_SAVE_REASON =
  'Duplicate save rejected: the same draft was sent less than 60 seconds ago. Do not send it again; tell the user the result of the previous call.';

export interface CaseContext {
  ok: true;
  issueKey: string;
  case: {
    entityIncidentCode: string;
    entity: RegulatoryCase['entity'];
    awarenessAt: string;
    classifiedMajorAt: string;
    classification: { criteria: Array<{ id: string; label: string }>; rationale: string; decidedAt: string };
  };
  deadlines: {
    initial: string;
    initialBoundBy: string;
    intermediate: string;
    intermediateBasis: string;
    final: string;
    finalBasis: string;
  };
  evidence: {
    collectedAt: string;
    items: Array<{ id: string; source: EvidenceSource; title: string; url: string; excerpt: string; status?: string }>;
    warnings: string[];
  };
  /** Fields the backend overwrites, per report kind; the agent may leave them out. */
  backendSetFields: { initial: string[]; intermediate: string[] };
  /** Ids of the criteria the case was classified on. */
  classificationCriteria: string[];
  /** Threshold fields (2.6; 3.18-3.20) whose criterion was not met: the backend marks them not applicable. */
  notApplicableFields: Array<{ field: string; criterion: string }>;
  latestReportVersionId: string | null;
  /** First submission of the initial notification to the regulator, or null. */
  initialSubmission: { versionId: string; regulatorReference: string; submittedAt: string } | null;
  /**
   * The report due next: 'initial' until the initial notification is
   * submitted, then 'intermediate', then 'final' (not implemented).
   */
  nextReport: ReportStage;
}

/**
 * get-case-context's response, or a structured error when the case is not
 * ready (no case, not classified as major, no evidence collected).
 */
export function buildCaseContext(
  issueKey: string,
  regulatoryCase: RegulatoryCase | null,
  evidence: EvidenceRecord | null,
): CaseContext | ActionError {
  const state = panelState(regulatoryCase);
  if (!regulatoryCase || state === 'no-case') {
    return actionError('CASE_NOT_OPEN', `No regulatory case is open for ${issueKey}. Open one in the DORA Command Center panel on the issue.`);
  }
  if (state !== 'classified' || !regulatoryCase.classification || !regulatoryCase.classifiedMajorAt) {
    return actionError('CASE_NOT_CLASSIFIED', `The case for ${issueKey} is not classified as major yet. Classify it in the DORA Command Center panel first.`);
  }
  if (!evidence || evidence.items.length === 0) {
    return actionError('EVIDENCE_NOT_COLLECTED', `No evidence has been collected for ${issueKey}. Click "Collect evidence" in the DORA Command Center panel first.`);
  }

  const d = caseDeadlines(regulatoryCase);
  if (!d) return actionError('INTERNAL_ERROR', `Stored case timestamps for ${issueKey} cannot be parsed`);
  const initial = firstSubmission(regulatoryCase.submissions, 'initial');
  const label = (id: string) => MAJOR_CRITERIA.find((c) => c.id === id)?.label ?? id;

  return {
    ok: true,
    issueKey,
    case: {
      entityIncidentCode: regulatoryCase.entityIncidentCode,
      entity: regulatoryCase.entity,
      awarenessAt: regulatoryCase.awarenessAt,
      classifiedMajorAt: regulatoryCase.classifiedMajorAt,
      classification: {
        criteria: regulatoryCase.classification.criteria.map((id) => ({ id, label: label(id) })),
        rationale: regulatoryCase.classification.rationale,
        decidedAt: regulatoryCase.classification.decidedAt,
      },
    },
    deadlines: {
      initial: d.initialDeadline.toISOString(),
      initialBoundBy: d.initialBoundBy,
      intermediate: d.intermediateDeadline.toISOString(),
      intermediateBasis: d.intermediateBasis,
      final: d.finalDeadline.toISOString(),
      finalBasis: d.finalBasis,
    },
    evidence: {
      collectedAt: evidence.collectedAt,
      items: evidence.items.map((e) => ({
        id: e.id,
        source: e.source,
        title: e.title,
        url: e.url,
        excerpt: e.excerpt,
        ...(e.status ? { status: e.status } : {}),
      })),
      warnings: (evidence.warnings ?? []).map((w) => `${w.source}${w.ref ? ` ${w.ref}` : ''}: ${w.message}`),
    },
    backendSetFields: { initial: [...BACKEND_FIELDS], intermediate: [...INTERMEDIATE_BACKEND_FIELDS] },
    classificationCriteria: [...regulatoryCase.classification.criteria],
    // Threshold fields of criteria the case was not classified on: leave them out.
    notApplicableFields: [
      ...notApplicableFields('initial', regulatoryCase.classification.criteria),
      ...notApplicableFields('intermediate', regulatoryCase.classification.criteria),
    ].map((f) => ({
      field: `${f.annex} ${f.key}`,
      criterion: f.criterion as string,
    })),
    latestReportVersionId: regulatoryCase.reportVersionIds?.at(-1) ?? null,
    initialSubmission: initial
      ? { versionId: initial.versionId, regulatorReference: initial.regulatorReference, submittedAt: initial.submittedAt }
      : null,
    nextReport: nextReport(regulatoryCase.submissions),
  };
}
