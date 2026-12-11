/**
 * Rovo actions for the DORA Reporting Officer agent.
 *
 *   get-case-context   (GET)    case summary, deadlines, evidence registry
 *   save-report-draft  (CREATE) validate + store an initial notification or intermediate report draft
 *
 * Every handler returns a structured result and never throws:
 * { ok: true, ... } or { ok: false, errorCode, message }. save-report-draft
 * returns { ok: true, versionId, ... } or { ok: false, errorCode, message,
 * fieldErrors: [{ field, problem, fix }] }, the message starting "Draft NOT saved.".
 *
 * Issue selection: the issue in payload.context (the issue the user has Rovo
 * open on) wins. An LLM-supplied issueKey is only used when there is no issue
 * context, and only after checking the user can browse that issue, because
 * action inputs come from the model and must not be trusted for authorization.
 */
import api, { authorize, route } from '@forge/api';
import {
  actionError,
  buildCaseContext,
  DUPLICATE_SAVE_REASON,
  isDuplicateSave,
  resolveIssueKey,
  saveError,
  type ActionError,
} from '../domain/agentContext';
import { canonicalJson, sha256Hex } from '../domain/certificate';
import { resolveCaller } from './caller';
import { statusCounts, validateReportDraft } from '../domain/report';
import { INITIAL_NOT_SUBMITTED_MESSAGE } from '../domain/intermediateReport';
import { firstSubmission } from '../domain/submission';
import { panelState } from '../domain/regulatoryCase';
import { getEvidence, getLastSave, getRegulatoryCase, getVersionKinds, saveReportVersion, setLastSave } from '../storage';
import { versionLabel } from '../domain/reportFields';

/** Forge function context (second handler argument); the caller is resolved by resolveCaller. */
interface ActionContext {
  principal?: { accountId?: string };
  accountId?: string;
}

/** BROWSE_PROJECTS on the issue for the invoking user (Authorize API, via the Jira bulk permissions API). */
async function userCanBrowse(issueKey: string): Promise<boolean> {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=project`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return false;
  const { id } = (await res.json()) as { id: string };
  const result = await authorize().onJira([{ permissions: ['BROWSE_PROJECTS'], issues: [id] }]);
  return result.some((r) => r.permission === 'BROWSE_PROJECTS' && (r.issues ?? []).map(String).includes(String(id)));
}

async function issueFor(action: string, payload: unknown): Promise<{ issueKey: string } | ActionError> {
  const resolved = resolveIssueKey(payload);
  if (!resolved) {
    console.log(`${action}: NO_ISSUE (no issue key in payload.context.jira or input)`);
    return actionError('NO_ISSUE', 'No Jira issue in context. Open Rovo from the incident issue, or give its issue key.');
  }
  if (resolved.source === 'input') {
    let allowed = false;
    try {
      allowed = await userCanBrowse(resolved.issueKey);
    } catch (e) {
      console.error(`${action}: BROWSE_PROJECTS check threw for ${resolved.issueKey}`, e);
    }
    if (!allowed) {
      console.log(`${action}: FORBIDDEN (BROWSE_PROJECTS check failed for input issueKey ${resolved.issueKey})`);
      return actionError('FORBIDDEN', `You do not have access to ${resolved.issueKey}, or it does not exist.`);
    }
  }
  return { issueKey: resolved.issueKey };
}

export async function getCaseContext(payload: unknown, _context?: ActionContext) {
  try {
    const target = await issueFor('get-case-context', payload);
    if ('ok' in target) return target;
    const [c, ev] = await Promise.all([getRegulatoryCase(target.issueKey), getEvidence(target.issueKey)]);
    if (!c.ok) return actionError('STORAGE_ERROR', c.error);
    if (!ev.ok) return actionError('STORAGE_ERROR', ev.error);
    return buildCaseContext(target.issueKey, c.value, ev.value);
  } catch (e) {
    console.error('get-case-context failed', e);
    return actionError('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
  }
}

/** The `kind` in a report JSON string, if it parses (validation reports any JSON error). */
function draftKindOf(reportJson: string): unknown {
  try {
    return (JSON.parse(reportJson) as { kind?: unknown } | null)?.kind;
  } catch {
    return undefined;
  }
}

/** Hash of what the agent sent (kind input + report JSON, key order ignored when it parses). */
function contentHash(reportJson: string, kind: unknown): string {
  let report: unknown = reportJson;
  try {
    report = JSON.parse(reportJson);
  } catch {
    // unparseable: hash the raw string
  }
  return sha256Hex(canonicalJson({ kind: kind ?? null, report }));
}

export async function saveReportDraft(payload: unknown, context?: ActionContext) {
  try {
    // requestedBy: /myself as the user, then the function context; never the payload.
    // The four-eyes rule depends on it, so an unknown caller fails closed.
    const caller = await resolveCaller('save-report-draft', context);
    if (!caller) {
      console.log('save-report-draft: USER_UNKNOWN');
      return saveError('USER_UNKNOWN', 'The user calling this action could not be identified.');
    }
    const requestedBy = caller.accountId;
    const target = await issueFor('save-report-draft', payload);
    if ('ok' in target) return saveError(target.errorCode, target.message);
    const { issueKey } = target;

    const { reportJson, kind } = (payload ?? {}) as { reportJson?: unknown; kind?: unknown };
    if (typeof reportJson !== 'string' || reportJson.trim() === '') {
      return saveError('SCHEMA_INVALID', '', [
        { field: 'reportJson', problem: 'is missing', fix: 'Send the complete report as one JSON string in reportJson.' },
      ]);
    }
    // Empty kind input = not given: the report JSON's own kind decides.
    const requestedKind = typeof kind === 'string' && kind.trim() === '' ? undefined : kind;

    // Stops retry loops: the same content from the same user on the issue within
    // 60 s of the last recorded call is refused (refused calls are not recorded).
    const hash = contentHash(reportJson, requestedKind);
    const now = new Date();
    if (isDuplicateSave(await getLastSave(issueKey, requestedBy), hash, now)) {
      console.log(`save-report-draft: DUPLICATE_SAVE on ${issueKey}`);
      return saveError('DUPLICATE_SAVE', DUPLICATE_SAVE_REASON);
    }
    await setLastSave(issueKey, requestedBy, { hash, at: now.toISOString() });

    const c = await getRegulatoryCase(issueKey);
    if (!c.ok) return saveError('STORAGE_ERROR', c.error);
    if (!c.value) return saveError('CASE_NOT_OPEN', `No regulatory case is open for ${issueKey}.`);
    if (panelState(c.value) !== 'classified') {
      return saveError('CASE_NOT_CLASSIFIED', `The case for ${issueKey} is not classified as major yet.`);
    }
    const ev = await getEvidence(issueKey);
    if (!ev.ok) return saveError('STORAGE_ERROR', ev.error);
    if (!ev.value || ev.value.items.length === 0) {
      return saveError('EVIDENCE_NOT_COLLECTED', `No evidence has been collected for ${issueKey}.`);
    }

    const initialSubmission = firstSubmission(c.value.submissions, 'initial');
    if (!initialSubmission && (requestedKind ?? draftKindOf(reportJson)) === 'intermediate') {
      return saveError('INITIAL_NOT_SUBMITTED', INITIAL_NOT_SUBMITTED_MESSAGE);
    }
    const validated = validateReportDraft(
      reportJson,
      {
        regulatoryCase: c.value,
        evidenceIds: new Set(ev.value.items.map((e) => e.id)),
        evidenceText: new Map(ev.value.items.map((e) => [e.id, `${e.title}\n${e.excerpt}`])),
        initialSubmission,
      },
      requestedKind,
    );
    if (!validated.ok) {
      console.log(`save-report-draft: SCHEMA_INVALID on ${issueKey}: ${validated.fieldErrors.map((e) => e.field).join(', ')}`);
      return saveError('SCHEMA_INVALID', '', validated.fieldErrors);
    }

    const version = await saveReportVersion(issueKey, validated.body, 'rovo-agent', {
      createdBy: requestedBy,
      requestedBy,
    });
    // The label numbers versions per kind ("Intermediate report v1"); versionId is the stored id.
    const updatedCase = await getRegulatoryCase(issueKey);
    const label = versionLabel(version, updatedCase.ok ? await getVersionKinds(issueKey, updatedCase.value) : {});
    return {
      ok: true as const,
      versionId: version.versionId,
      versionLabel: label,
      issueKey,
      kind: version.kind,
      counts: statusCounts(version.body),
      missingInformation: version.body.missingInformation,
      message: `Draft ${version.versionId} saved (${label}). It is shown in the DORA Command Center panel on ${issueKey}.`,
    };
  } catch (e) {
    console.error('save-report-draft failed', e);
    return saveError('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
  }
}
