/**
 * Read-only MCP tools (rovo:mcp module dora-mcp, Preview):
 *
 *   get-case-status         case state, criteria, deadlines (with Art. 5(4) adjustments), stage, report versions
 *   get-missing-fields      unknown fields of the newest draft, whom to ask, fact-only marker
 *   get-report-certificate  approved versions: hash, prevHash, submission, verification recomputed now
 *
 * They read KVS only and change nothing. Every call names an issue (input
 * issueKey, or the issue in payload.context) and is refused unless the
 * invoking user can browse that issue (Authorize API). The same FORBIDDEN
 * answer is given for an issue that does not exist, so nothing is disclosed.
 * Handlers never throw: { ok: true, ... } or { ok: false, errorCode, message }.
 */
import { actionError, resolveIssueKey, type ActionError } from '../domain/agentContext';
import { buildCaseStatus, buildCertificates, buildMissingFields } from '../domain/mcpTools';
import type { RegulatoryCase } from '../domain/regulatoryCase';
import type { ReportVersion } from '../domain/reportFields';
import { reportingCalendarConfig } from '../config';
import { userCanBrowse } from '../rovo/permissions';
import { getRegulatoryCase, getReportVersion } from '../storage';

const forbidden = (issueKey: string) =>
  actionError('FORBIDDEN', `You do not have access to ${issueKey}, or it does not exist.`);

/** The issue of the call, once the caller is known to be allowed to browse it. */
async function authorizedIssue(tool: string, payload: unknown): Promise<{ issueKey: string } | ActionError> {
  const resolved = resolveIssueKey(payload);
  // resolveIssueKey accepts only well-formed keys (PROJ-123).
  if (!resolved) return actionError('NO_ISSUE', 'Give the Jira issue key of the incident, e.g. NBOPS-1.');
  const { issueKey } = resolved;
  let allowed = false;
  try {
    allowed = await userCanBrowse(issueKey);
  } catch (e) {
    console.error(`${tool}: BROWSE_PROJECTS check threw for ${issueKey}`, e);
  }
  if (!allowed) {
    console.log(`${tool}: FORBIDDEN (BROWSE_PROJECTS check failed for ${issueKey})`);
    return forbidden(issueKey);
  }
  return { issueKey };
}

/** The case and its report versions, oldest first. */
async function load(issueKey: string): Promise<{ c: RegulatoryCase | null; versions: ReportVersion[] } | ActionError> {
  const c = await getRegulatoryCase(issueKey);
  if (!c.ok) return actionError('STORAGE_ERROR', c.error);
  const ids = c.value?.reportVersionIds ?? [];
  const versions = await Promise.all(ids.map((id) => getReportVersion(issueKey, id)));
  const missing = ids.filter((_, i) => !versions[i]);
  if (missing.length) return actionError('STORAGE_ERROR', `Report version(s) ${missing.join(', ')} of ${issueKey} are missing from storage`);
  return { c: c.value, versions: versions as ReportVersion[] };
}

async function run<T>(
  tool: string,
  payload: unknown,
  build: (issueKey: string, c: RegulatoryCase | null, versions: ReportVersion[]) => T | ActionError,
): Promise<T | ActionError> {
  try {
    const target = await authorizedIssue(tool, payload);
    if ('ok' in target) return target;
    const loaded = await load(target.issueKey);
    if ('ok' in loaded) return loaded;
    return build(target.issueKey, loaded.c, loaded.versions);
  } catch (e) {
    console.error(`${tool} failed`, e);
    return actionError('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
  }
}

export const getCaseStatus = (payload: unknown) =>
  run('get-case-status', payload, (key, c, versions) => buildCaseStatus(key, c, versions, reportingCalendarConfig()));

export const getMissingFields = (payload: unknown) => run('get-missing-fields', payload, buildMissingFields);

export const getReportCertificate = (payload: unknown) =>
  run('get-report-certificate', payload, (key, c, versions) =>
    buildCertificates(key, c, versions, (payload as { kind?: unknown } | null)?.kind),
  );
