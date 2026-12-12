import Resolver from '@forge/resolver';
import api, { authorize, route, type APIResponse } from '@forge/api';
import { kvs } from '@forge/kvs';
import type {
  CaseResult,
  DemoOptions,
  DemoResult,
  EvidenceResult,
  PanelData,
  ApproveResult,
  ReportResult,
  Section,
  VerifyResult,
  HistoryResult,
  SubmitResult,
  IncidentInfo,
  RunbookLink,
} from '../shared/types';
import {
  buildEvidence,
  COMMENT_LIMIT,
  CONFLUENCE_SEARCH_LIMIT,
  evidenceKey,
  KVS_VALUE_LIMIT_BYTES,
  LINKED_ISSUE_LIMIT,
  linkedIssueTargets,
  recordSizeBytes,
  selectRelevantPages,
  type ConfluencePageResponse,
  type ConfluenceSearchResponse,
  type EvidenceRecord,
  type JiraCommentPage,
  type JiraIssueResponse,
  type LinkedIssueFetch,
} from '../domain/evidence';
import { buildRelevantPagesCql, extractKeywords } from '../domain/keywords';
import { fieldErrorText, generateSkeleton, validateReportDraft } from '../domain/report';
import { generateIntermediateSkeleton } from '../domain/intermediateReport';
import {
  getEvidence,
  getLatestReport,
  getRegulatoryCase,
  getReportVersion,
  getVersionKinds,
  previousApproved,
  putReportVersion,
  saveReportVersion,
  updateCase,
} from '../storage';
import {
  checkApproval,
  checkRequestChanges,
  EDIT_PERMISSION_MESSAGE,
  isLateSubmission,
  requestChangesVersion,
} from '../domain/approval';
import { approveVersion, createSubmission, verifyVersion } from '../domain/certificate';
import { reportingCalendarConfig } from '../config';
import { caseDeadlines, checkSubmission, deadlineFor, draftKind, firstSubmission, submissionFor } from '../domain/submission';
import { formatDualIso, resolveTimeZone, TIME_ZONE_ENV } from '../domain/time';
import { versionLabel, type ReportVersion } from '../domain/reportFields';
import { approvalCommentText, submissionCommentText } from '../domain/auditComments';
import {
  DEMO_CLASSIFICATION,
  demoPages,
  demoLinkedIssues,
  demoLabelBody,
  demoPageUpdateBody,
  hasDemoLabel,
  DEMO_PAGE_LABEL,
  createdElementNumbers,
  withUntranslatedNames,
  DEMO_PRIORITY_NAME,
  demoIncidentFields,
  descriptionWithIncidentKey,
  findPriorityId,
  isPriorityFieldError,
  doneTransition,
  demoComments,
  demoIssueUpdates,
  demoKey,
  demoTimeline,
  LINKED_TYPE_PREFERENCE,
  pickMainIssueType,
  pickIssueType,
  type DemoPage,
  type DemoRecord,
  type IssueTypeMeta,
} from '../domain/demoScenario';
import {
  caseKey,
  panelState,
  classifyAsMajor,
  openCase,
  type RegulatoryCase,
  type RegulatoryEntity,
} from '../domain/regulatoryCase';

/** Confluence space key that holds runbooks. Set with: forge variables set RUNBOOK_SPACE_KEY PAYENG */
const SPACE_KEY_ENV = 'RUNBOOK_SPACE_KEY';

const resolver = new Resolver();

async function failure(res: APIResponse, what: string): Promise<{ ok: false; error: string }> {
  // Keep the body: scope errors (401/403) explain which scope is missing.
  const body = (await res.text()).slice(0, 500);
  console.error(`${what} failed`, res.status, body);
  return { ok: false, error: `${what}: HTTP ${res.status} ${body}` };
}

async function getIncident(issueKey: string): Promise<Section<IncidentInfo>> {
  const res = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,created,priority`, {
      headers: { Accept: 'application/json' },
    });
  if (!res.ok) return failure(res, 'Jira GET issue');

  const issue = (await res.json()) as {
    key: string;
    fields: {
      summary: string;
      created: string;
      priority?: { name?: string } | null;
    };
  };

  return {
    ok: true,
    value: {
      key: issue.key,
      summary: issue.fields.summary,
      created: issue.fields.created,
      priority: issue.fields.priority?.name ?? null,
    },
  };
}

/**
 * The case's Confluence space (set when the demo scenario created pages in a
 * chosen space), else RUNBOOK_SPACE_KEY; validated before it is put into CQL.
 */
function runbookSpaceKey(caseSpaceKey?: string): Section<string> {
  const spaceKey = caseSpaceKey || process.env[SPACE_KEY_ENV];
  if (!spaceKey) {
    return { ok: false, error: `Variable ${SPACE_KEY_ENV} is not set (forge variables set ${SPACE_KEY_ENV} <KEY>)` };
  }
  // Space keys are alphanumeric; personal spaces start with "~".
  if (!/^~?[A-Za-z0-9_-]+$/.test(spaceKey)) {
    return { ok: false, error: `${SPACE_KEY_ENV} "${spaceKey}" is not a valid space key` };
  }
  return { ok: true, value: spaceKey };
}

async function getRunbooks(caseSpaceKey?: string): Promise<Section<RunbookLink[]>> {
  const key = runbookSpaceKey(caseSpaceKey);
  if (!key.ok) return key;
  const spaceKey = key.value;

  // v2 GET /pages?title= filters by title but the docs do not promise "contains",
  // so use CQL's CONTAINS operator (~). Scope: search:confluence.
  const cql = `space = "${spaceKey}" AND type = page AND title ~ "Runbook" ORDER BY title`;
  const res = await api
    .asUser()
    .requestConfluence(route`/wiki/rest/api/search?cql=${cql}&limit=${25}`, {
      headers: { Accept: 'application/json' },
    });
  if (!res.ok) return failure(res, 'Confluence search');

  const body = (await res.json()) as {
    results: Array<{
      title?: string;
      url?: string;
      content?: { id: string; title: string; _links?: { webui?: string } };
    }>;
    _links?: { base?: string };
  };
  const base = body._links?.base ?? '';

  return {
    ok: true,
    value: body.results
      .filter((r) => r.content)
      .map((r) => ({
        id: r.content!.id,
        title: r.content!.title,
        url: base + (r.content!._links?.webui ?? r.url ?? ''),
      })),
  };
}


// ---------------------------------------------------------------------------
// Evidence Registry: fetch only. What becomes evidence is decided in
// domain/evidence.ts (buildEvidence), which is unit tested.
// ---------------------------------------------------------------------------

/** Never throws: any failure (HTTP or network) becomes { ok: false }. */
async function fetchJson<T>(what: string, call: () => Promise<APIResponse>): Promise<Section<T>> {
  try {
    const res = await call();
    if (!res.ok) return failure(res, what);
    return { ok: true, value: (await res.json()) as T };
  } catch (e) {
    return { ok: false, error: `${what}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const jsonHeaders = { headers: { Accept: 'application/json' } };

function fetchEvidenceIssue(issueKey: string): Promise<Section<JiraIssueResponse>> {
  return fetchJson('Jira GET issue', () =>
    api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description,status,issuelinks`, jsonHeaders),
  );
}

function fetchComments(issueKey: string): Promise<Section<JiraCommentPage>> {
  return fetchJson('Jira GET comments', () =>
    api
      .asUser()
      .requestJira(
        route`/rest/api/3/issue/${issueKey}/comment?orderBy=created&maxResults=${COMMENT_LIMIT}`,
        jsonHeaders,
      ),
  );
}

function fetchLinkedIssue(key: string): Promise<Section<JiraIssueResponse>> {
  return fetchJson(`Jira GET linked issue ${key}`, () =>
    api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary,status,description`, jsonHeaders),
  );
}

/**
 * Pages in RUNBOOK_SPACE_KEY matching the incident's keywords, plus Runbook /
 * Policy / Service Overview pages, ranked by relevance (no ORDER BY). More
 * results than needed are requested so templates and the homepage can be
 * dropped in selectRelevantPages. Scope: search:confluence.
 */
async function fetchConfluencePages(keywords: string[], caseSpaceKey?: string): Promise<Section<ConfluenceSearchResponse>> {
  const key = runbookSpaceKey(caseSpaceKey);
  if (!key.ok) return key;
  const cql = buildRelevantPagesCql(key.value, keywords);
  // excerpt=indexed_unescaped: plain-text excerpt from the index, no highlight markup.
  return fetchJson('Confluence search', () =>
    api
      .asUser()
      .requestConfluence(
        route`/wiki/rest/api/search?cql=${cql}&limit=${CONFLUENCE_SEARCH_LIMIT}&excerpt=indexed_unescaped`,
        jsonHeaders,
      ),
  );
}

/** Page body as ADF (no plain-text format exists in v2). Scope: read:page:confluence. */
function fetchPageBody(pageId: string): Promise<Section<ConfluencePageResponse>> {
  return fetchJson(`Confluence GET page ${pageId}`, () =>
    api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`, jsonHeaders),
  );
}

/**
 * homepageId of RUNBOOK_SPACE_KEY, so the space homepage is not taken as
 * evidence. v2 GET /spaces?keys= is the only documented source of the id.
 * Scope: read:space:confluence.
 */
async function fetchSpaceHomepageId(caseSpaceKey?: string): Promise<Section<string | null>> {
  const key = runbookSpaceKey(caseSpaceKey);
  if (!key.ok) return key;
  const res = await fetchJson<{ results?: Array<{ key?: string; homepageId?: string | number | null }> }>(
    'Confluence GET space',
    () => api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${key.value}&limit=${1}`, jsonHeaders),
  );
  if (!res.ok) return res;
  const space = res.value.results?.find((s) => s.key === key.value) ?? res.value.results?.[0];
  return { ok: true, value: space?.homepageId != null ? String(space.homepageId) : null };
}

/**
 * Entity recorded on every case opened by this installation. Defaults match
 * the NovaBank dataset; override per environment with forge variables
 * ENTITY_NAME / ENTITY_LEI / ENTITY_TYPE / ENTITY_MEMBER_STATE.
 */
function entityFromEnv(): RegulatoryEntity {
  return {
    name: process.env.ENTITY_NAME ?? 'NovaBank',
    lei: process.env.ENTITY_LEI ?? '',
    type: process.env.ENTITY_TYPE ?? 'credit-institution',
    memberState: process.env.ENTITY_MEMBER_STATE ?? 'DE',
  };
}

/** Entity time zone for display (forge variable ENTITY_TIMEZONE, default Europe/Berlin). */
const entityTimeZone = () => resolveTimeZone(process.env[TIME_ZONE_ENV]);

/**
 * Display name for an accountId: GET /rest/api/3/user?accountId= (scope
 * read:jira-user). null when the user cannot be read; callers show the accountId.
 */
async function fetchDisplayName(accountId: string): Promise<string | null> {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/user?accountId=${accountId}`, jsonHeaders);
    if (!res.ok) return null;
    const user = (await res.json()) as { displayName?: unknown };
    return typeof user.displayName === 'string' && user.displayName.trim() ? user.displayName : null;
  } catch {
    return null;
  }
}

/** accountId -> display name for the ids that could be resolved. */
async function displayNames(ids: Array<string | undefined>): Promise<Record<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))];
  const names = await Promise.all(unique.map(fetchDisplayName));
  return Object.fromEntries(unique.flatMap((id, i) => (names[i] ? [[id, names[i]]] : [])));
}

const reportPeople = (v: ReportVersion | null | undefined) =>
  v ? [v.createdBy, v.requestedBy, v.approvedBy, v.review?.reviewer] : [];

/** Plain-text comment on the incident, as the approving user (scope write:jira-work). */
async function addIssueComment(issueKey: string, text: string): Promise<Section<string>> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
    }),
  });
  if (!res.ok) return failure(res, 'Jira POST comment');
  const created = (await res.json()) as { id?: string };
  return { ok: true, value: String(created.id ?? '') };
}

function issueKeyFromContext(context: { extension?: { issue?: { key?: string } } }): string | null {
  return context.extension?.issue?.key ?? null;
}

resolver.define('getPanelData', async ({ context }): Promise<PanelData> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) {
    const error = 'No issue in context (is this running in jira:issuePanel?)';
    return {
      incident: { ok: false, error },
      regulatoryCase: { ok: false, error },
      runbooks: { ok: false, error },
      evidence: { ok: false, error },
      report: { ok: false, error },
      approvedReport: { ok: false, error },
      timeZone: entityTimeZone(),
      calendar: reportingCalendarConfig(),
      people: {},
      versionKinds: {},
    };
  }
  // Independent sections: one failure must not hide the others.
  const casePromise = getRegulatoryCase(issueKey).catch((e: unknown) => ({ ok: false as const, error: String(e) }));
  const [incident, regulatoryCase, runbooks, evidence] = await Promise.all([
    getIncident(issueKey).catch((e: unknown) => ({ ok: false as const, error: String(e) })),
    casePromise,
    casePromise
      .then((c) => getRunbooks(c.ok ? c.value?.runbookSpaceKey : undefined))
      .catch((e: unknown) => ({ ok: false as const, error: String(e) })),
    getEvidence(issueKey).catch((e: unknown) => ({ ok: false as const, error: String(e) })),
  ]);
  const unavailable = { ok: false as const, error: 'Regulatory case unavailable' };
  const [report, approvedReport, versionKinds] = regulatoryCase.ok
    ? await Promise.all([
        getLatestReport(issueKey, regulatoryCase.value).catch((e: unknown) => ({ ok: false as const, error: String(e) })),
        regulatoryCase.value
          ? previousApproved(issueKey, regulatoryCase.value).then(
              (value) => ({ ok: true as const, value }),
              (e: unknown) => ({ ok: false as const, error: String(e) }),
            )
          : Promise.resolve({ ok: true as const, value: null }),
        // Display only: a failure leaves the plain version ids.
        getVersionKinds(issueKey, regulatoryCase.value).catch(() => ({})),
      ])
    : [unavailable, unavailable, {}];
  const people = await displayNames([
    regulatoryCase.ok ? regulatoryCase.value?.classification?.decidedBy : undefined,
    ...(regulatoryCase.ok ? (regulatoryCase.value?.submissions ?? []).map((s) => s.submittedBy) : []),
    ...reportPeople(report.ok ? report.value : null),
    ...reportPeople(approvedReport.ok ? approvedReport.value : null),
  ]);
  return {
    incident,
    regulatoryCase,
    runbooks,
    evidence,
    report,
    approvedReport,
    timeZone: entityTimeZone(),
    calendar: reportingCalendarConfig(),
    people,
    versionKinds,
  };
});

/** Latest report only, for the panel's reload after Rovo saved a draft. */
resolver.define('getReport', async ({ context }): Promise<ReportResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  try {
    const c = await getRegulatoryCase(issueKey);
    if (!c.ok) return c;
    return await getLatestReport(issueKey, c.value);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

/**
 * "Generate skeleton": a draft without Rovo, built only from the case and the
 * evidence (initial: domain/report.ts generateSkeleton; once the initial
 * notification is submitted, an intermediate report: generateIntermediateSkeleton),
 * validated by the same rules as agent drafts and stored as a new version.
 */
resolver.define('generateSkeleton', async ({ context }): Promise<ReportResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  // The trigger is recorded as the drafter, for the four-eyes rule.
  const accountId: string | undefined = context.accountId;
  if (!accountId) return { ok: false, error: 'No accountId in resolver context' };
  try {
    const [c, ev] = await Promise.all([getRegulatoryCase(issueKey), getEvidence(issueKey)]);
    if (!c.ok) return c;
    if (!ev.ok) return ev;
    if (!c.value || panelState(c.value) !== 'classified') {
      return { ok: false, error: 'The case must be classified as major before drafting a report' };
    }
    if (!ev.value || ev.value.items.length === 0) {
      return { ok: false, error: 'Collect evidence before drafting a report' };
    }
    const initialSubmission = firstSubmission(c.value.submissions, 'initial');
    const skeleton =
      draftKind(c.value.submissions) === 'intermediate' && initialSubmission
        ? generateIntermediateSkeleton(initialSubmission, c.value.classification?.criteria ?? [])
        : generateSkeleton(c.value, ev.value.items);
    const validated = validateReportDraft(skeleton, {
      regulatoryCase: c.value,
      evidenceIds: new Set(ev.value.items.map((e) => e.id)),
      initialSubmission,
    });
    if (!validated.ok) return { ok: false, error: `Skeleton failed validation: ${validated.fieldErrors.map(fieldErrorText).join('; ')}` };
    const version = await saveReportVersion(issueKey, validated.body, 'skeleton-generator', {
      createdBy: accountId,
    });
    return { ok: true, value: version };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

resolver.define(
  'openRegulatoryCase',
  async ({ payload, context }): Promise<CaseResult> => {
    const issueKey = issueKeyFromContext(context);
    if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
    try {
      const existing = await getRegulatoryCase(issueKey);
      if (!existing.ok) return existing;
      // Idempotent: opening an already-open case returns it unchanged rather
      // than overwriting the confirmed awareness time.
      if (existing.value) return { ok: true, value: existing.value };

      const regulatoryCase = openCase({
        issueKey,
        // Only awarenessAt is taken from the frontend; identity fields are ours.
        awarenessAt: (payload as { awarenessAt?: unknown } | undefined)?.awarenessAt,
        entity: entityFromEnv(),
        entityIncidentCode: `NB-${issueKey}`,
      });
      await kvs.set(caseKey(issueKey), regulatoryCase);
      return { ok: true, value: regulatoryCase };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },
);

resolver.define(
  'classifyAsMajor',
  async ({ payload, context }): Promise<CaseResult> => {
    const issueKey = issueKeyFromContext(context);
    if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
    // decidedBy comes from the authenticated resolver context only. Any
    // decidedBy/decidedAt in the payload is ignored.
    const decidedBy: string | undefined = context.accountId;
    if (!decidedBy) return { ok: false, error: 'No accountId in resolver context' };
    try {
      const existing = await getRegulatoryCase(issueKey);
      if (!existing.ok) return existing;
      const { criteria, rationale, classifiedMajorAt, dataLossesArt95b } = (payload ?? {}) as {
        criteria?: unknown;
        rationale?: unknown;
        classifiedMajorAt?: unknown;
        dataLossesArt95b?: unknown;
      };
      // classifiedMajorAt is validated here (not before awarenessAt, not in the future).
      // Validate against the case as read (throws with the reason), then write with updateCase.
      classifyAsMajor(existing.value, { criteria, rationale, decidedBy, classifiedMajorAt, dataLossesArt95b });
      const updated = await updateCase(issueKey, (c) => ({
        ok: true,
        value: classifyAsMajor(c, { criteria, rationale, decidedBy, classifiedMajorAt, dataLossesArt95b }),
      }));
      if (!updated.ok) return updated;
      return { ok: true, value: updated.value, people: await displayNames([decidedBy]) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },
);

/**
 * Collects all evidence for the incident and overwrites evidence:{issueKey}.
 * Synchronous: well under the 25 s UI resolver limit for the bounded fetches,
 * in three parallel rounds: (issue, comments, space homepage), then
 * (<=20 linked issues, 1 Confluence search), then (<=15 page bodies). durationMs is returned so the panel can show the real timing.
 */
resolver.define('collectEvidence', async ({ context }): Promise<EvidenceResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  const collectedBy: string | undefined = context.accountId;
  if (!collectedBy) return { ok: false, error: 'No accountId in resolver context' };
  return collectEvidenceFor(issueKey, collectedBy);
});

/** Collects and stores evidence for a classified case (panel button and demo scenario). */
async function collectEvidenceFor(issueKey: string, collectedBy: string): Promise<EvidenceResult> {
  const started = Date.now();
  try {
    // Server-side gate: evidence only for cases classified as major.
    const existingCase = await getRegulatoryCase(issueKey);
    if (!existingCase.ok) return existingCase;
    if (panelState(existingCase.value) !== 'classified') {
      return { ok: false, error: 'Evidence can only be collected after the case is classified as major' };
    }
    const spaceKey = existingCase.value?.runbookSpaceKey;

    // Round 1: independent sources in parallel.
    const [issue, comments, spaceHomepageId] = await Promise.all([
      fetchEvidenceIssue(issueKey),
      fetchComments(issueKey),
      fetchSpaceHomepageId(spaceKey),
    ]);

    // Round 2: linked issues (descriptions are not embedded in issuelinks) and
    // the Confluence search, whose keywords come from the incident and link summaries.
    const targets = issue.ok ? linkedIssueTargets(issue.value) : [];
    const keywords = extractKeywords([
      issue.ok ? issue.value.fields.summary : undefined,
      ...targets.map((t) => t.summary),
    ]);
    const [linkedIssues, confluence] = await Promise.all([
      Promise.all(
        targets
          .slice(0, LINKED_ISSUE_LIMIT)
          .map(async (t): Promise<LinkedIssueFetch> => ({ key: t.key, detail: await fetchLinkedIssue(t.key) })),
      ),
      fetchConfluencePages(keywords, spaceKey),
    ]);

    // Round 3: bodies of the pages that will be kept (search excerpts are ~50 characters).
    const homepageId = spaceHomepageId.ok ? spaceHomepageId.value : null;
    const selected = confluence.ok ? selectRelevantPages(confluence.value.results, homepageId) : [];
    const bodies = await Promise.all(selected.map((r) => fetchPageBody(r.content!.id)));
    const pageBodies = Object.fromEntries(selected.map((r, i) => [r.content!.id, bodies[i]]));

    const collectedAt = new Date().toISOString();
    const { items, warnings } = buildEvidence(
      { issue, comments, linkedIssues, linkedIssuesTotal: targets.length, confluence, spaceHomepageId, pageBodies },
      collectedAt,
      issueKey,
      entityTimeZone(),
    );

    // Do not replace an earlier good snapshot with an empty one.
    if (items.length === 0) {
      return { ok: false, error: `No evidence could be collected: ${warnings.map((w) => w.message).join('; ')}` };
    }

    const record: EvidenceRecord = { collectedAt, collectedBy, items, warnings };
    const size = recordSizeBytes(record);
    if (size > KVS_VALUE_LIMIT_BYTES) {
      return { ok: false, error: `Evidence record is ${size} bytes, over the KVS value limit of ${KVS_VALUE_LIMIT_BYTES}` };
    }
    await kvs.set(evidenceKey(issueKey), record);

    const durationMs = Date.now() - started;
    console.log('collectEvidence', issueKey, `keywords=${JSON.stringify(keywords)}`, `${items.length} items`, `${warnings.length} warnings`, `${size} bytes`, `${durationMs} ms`);
    return { ok: true, value: record, durationMs };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}


/**
 * EDIT_ISSUES on the incident for the calling user: Authorize API
 * (authorize().onJiraIssue(id).canEdit(), Jira bulk permissions API, scope
 * read:permission:jira). The issue id is read as the user (read:jira-work).
 * Any failure counts as no permission.
 */
async function callerCanEditIssue(issueKey: string): Promise<boolean> {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=project`, jsonHeaders);
    if (!res.ok) return false;
    const { id } = (await res.json()) as { id?: string };
    return id ? (await authorize().onJiraIssue(id).canEdit()) === true : false;
  } catch {
    return false;
  }
}

/** Deadline of a report kind for a case, or null when the case timestamps cannot be parsed. */
function deadlineOf(c: RegulatoryCase, kind: ReportVersion['kind']): Date | null {
  const d = caseDeadlines(c, reportingCalendarConfig());
  return d ? deadlineFor(kind, d) : null;
}

const forbidden = () => ({ ok: false as const, error: EDIT_PERMISSION_MESSAGE, errorCode: 'FORBIDDEN' as const });

/** Loads the case and the requested version for the review resolvers. */
async function loadVersion(
  issueKey: string,
  versionId: unknown,
): Promise<Section<{ regulatoryCase: RegulatoryCase; version: ReportVersion }>> {
  if (typeof versionId !== 'string' || versionId === '') return { ok: false, error: 'versionId is required' };
  const c = await getRegulatoryCase(issueKey);
  if (!c.ok) return c;
  if (!c.value) return { ok: false, error: `No regulatory case is open for ${issueKey}` };
  if (!(c.value.reportVersionIds ?? []).includes(versionId)) {
    return { ok: false, error: `Report version ${versionId} does not exist for ${issueKey}` };
  }
  const version = await getReportVersion(issueKey, versionId);
  if (!version) return { ok: false, error: `Report version ${versionId} is missing from storage` };
  return { ok: true, value: { regulatoryCase: c.value, version } };
}

/**
 * Approve: four-eyes rule and unknown-field acknowledgement (domain/approval),
 * then hash { body, approvedBy, approvedAt, prevHash } and store the version
 * as approved. Approved versions are never written again. Then a comment with
 * the hash is added to the incident; if that fails the approval stands and a
 * warning is returned.
 */
resolver.define('approveReport', async ({ payload, context }): Promise<ApproveResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  const approverId: string | undefined = context.accountId;
  try {
    if (!(await callerCanEditIssue(issueKey))) return forbidden();
    const { versionId, acknowledgedUnknown, lateReason } = (payload ?? {}) as {
      versionId?: unknown;
      acknowledgedUnknown?: unknown;
      lateReason?: unknown;
    };
    const loaded = await loadVersion(issueKey, versionId);
    if (!loaded.ok) return loaded;
    const { regulatoryCase, version } = loaded.value;

    // Late submission (Delegated Regulation (EU) 2025/301 Art 5(3)): approving the
    // first version of a report kind after that kind's deadline needs a reason,
    // stored and hashed. prevHash links to the previous approved version of any
    // kind: one chain per case (initial, then intermediate).
    const approvedAt = new Date();
    const prev = await previousApproved(issueKey, regulatoryCase, version.versionId);
    const prevSameKind = await previousApproved(issueKey, regulatoryCase, version.versionId, version.kind);
    const deadline = deadlineOf(regulatoryCase, version.kind);
    if (!deadline) return { ok: false, error: 'Stored case timestamps cannot be parsed' };
    const late = isLateSubmission(deadline, approvedAt, prevSameKind !== null);

    const check = checkApproval({
      version,
      latestVersionId: regulatoryCase.reportVersionIds?.at(-1),
      approverId,
      acknowledgedUnknown,
      late,
      lateReason,
    });
    if (!check.ok) return check;

    const approved = approveVersion(
      version,
      approverId!,
      approvedAt.toISOString(),
      prev?.hash ?? null,
      late ? (lateReason as string) : undefined,
    );
    await putReportVersion(issueKey, approved);

    const name = (await fetchDisplayName(approverId!)) ?? approverId!;
    const text = approvalCommentText({
      label: versionLabel(approved, await getVersionKinds(issueKey, regulatoryCase)),
      versionId: approved.versionId,
      name,
      at: formatDualIso(approved.approvedAt, entityTimeZone()),
      hash: approved.hash,
    });
    const comment = await addIssueComment(issueKey, text).catch((e: unknown) => ({
      ok: false as const,
      error: e instanceof Error ? e.message : String(e),
    }));
    return {
      ok: true,
      value: approved,
      people: await displayNames(reportPeople(approved)),
      ...(comment.ok ? {} : { warning: `Approved, but the Jira comment could not be added: ${comment.error}` }),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

/** Request changes: records reviewer, reason and time; a new draft becomes the next version. */
resolver.define('requestReportChanges', async ({ payload, context }): Promise<ApproveResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  const reviewer: string | undefined = context.accountId;
  if (!reviewer) return { ok: false, error: 'No accountId in resolver context' };
  try {
    if (!(await callerCanEditIssue(issueKey))) return forbidden();
    const { versionId, reason } = (payload ?? {}) as { versionId?: unknown; reason?: unknown };
    const loaded = await loadVersion(issueKey, versionId);
    if (!loaded.ok) return loaded;
    const { regulatoryCase, version } = loaded.value;
    const check = checkRequestChanges(version, regulatoryCase.reportVersionIds?.at(-1), reason);
    if (!check.ok) return check;
    const updated = requestChangesVersion(version, reviewer, reason as string, new Date().toISOString());
    await putReportVersion(issueKey, updated);
    return { ok: true, value: updated, people: await displayNames(reportPeople(updated)) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

/**
 * Mark as submitted: records that the newest approved version of its kind
 * (initial notification or intermediate report) was submitted to the regulator (reference, time, submitter from the resolver
 * context) with submissionHash, on the case; then comments on the incident.
 * No four-eyes rule (approval already applied it); the same user check as approve.
 */
resolver.define('submitReport', async ({ payload, context }): Promise<SubmitResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  const submitterId: string | undefined = context.accountId;
  try {
    if (!(await callerCanEditIssue(issueKey))) return forbidden();
    const { versionId, regulatorReference, submittedAt, lateReason } = (payload ?? {}) as {
      lateReason?: unknown;
      versionId?: unknown;
      regulatorReference?: unknown;
      submittedAt?: unknown;
    };
    const loaded = await loadVersion(issueKey, versionId);
    if (!loaded.ok) return loaded;
    const { regulatoryCase, version } = loaded.value;
    const newest = await previousApproved(issueKey, regulatoryCase, undefined, version.kind);
    const check = checkSubmission({
      version,
      isNewestApproved: newest?.versionId === version.versionId,
      existing: regulatoryCase.submissions ?? [],
      submitterId,
      regulatorReference,
      submittedAt,
      now: new Date(),
      deadline: deadlineOf(regulatoryCase, version.kind),
      lateReason,
    });
    if (!check.ok) return check;
    const submission = createSubmission(check.value);

    // Optimistic update: a draft saved by Rovo at the same moment is kept.
    const written = await updateCase(issueKey, (c) =>
      submissionFor(c.submissions, version.versionId)
        ? { ok: false, error: `Version ${version.versionId} is already recorded as submitted.` }
        : { ok: true, value: { ...c, submissions: [...(c.submissions ?? []), submission] } },
    );
    if (!written.ok) return written;
    const updated = written.value;

    const name = (await fetchDisplayName(submission.submittedBy)) ?? submission.submittedBy;
    const text = submissionCommentText({
      label: versionLabel(version, await getVersionKinds(issueKey, updated)),
      versionId: submission.versionId,
      name,
      at: formatDualIso(submission.submittedAt, entityTimeZone()),
      regulatorReference: submission.regulatorReference,
      submissionHash: submission.submissionHash,
    });
    const comment = await addIssueComment(issueKey, text).catch((e: unknown) => ({
      ok: false as const,
      error: e instanceof Error ? e.message : String(e),
    }));
    return {
      ok: true,
      value: updated,
      people: { [submission.submittedBy]: name },
      ...(comment.ok ? {} : { warning: `Recorded as submitted, but the Jira comment could not be added: ${comment.error}` }),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

/** Version history: every report version of the case, read from KVS in version order. */
resolver.define('getReportHistory', async ({ context }): Promise<HistoryResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  try {
    const c = await getRegulatoryCase(issueKey);
    if (!c.ok) return c;
    const ids = c.value?.reportVersionIds ?? [];
    const versions = await Promise.all(ids.map((id) => getReportVersion(issueKey, id)));
    const missing = ids.filter((_, i) => !versions[i]);
    if (missing.length) return { ok: false, error: `Report versions missing from storage: ${missing.join(', ')}` };
    const all = versions as ReportVersion[];
    return { ok: true, value: all, people: await displayNames(all.flatMap(reportPeople)) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

/**
 * Verify integrity: re-reads the version from KVS, recomputes its hash and
 * checks prevHash against the stored hash of the previous approved version.
 */
resolver.define('verifyReport', async ({ payload, context }): Promise<VerifyResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  try {
    const loaded = await loadVersion(issueKey, (payload as { versionId?: unknown } | undefined)?.versionId);
    if (!loaded.ok) return loaded;
    const { regulatoryCase, version } = loaded.value;
    if (version.status !== 'approved') return { ok: false, error: `Version ${version.versionId} is not approved` };
    const prev = await previousApproved(issueKey, regulatoryCase, version.versionId);
    return {
      ok: true,
      value: verifyVersion(version, prev?.hash ?? null, submissionFor(regulatoryCase.submissions, version.versionId)),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

// ---------------------------------------------------------------------------
// Load NovaBank demo scenario
// ---------------------------------------------------------------------------

/** Project of the issue the panel is on: extension context, else the issue's project field. */
async function projectKeyFor(
  context: { extension?: { project?: { key?: string } } },
  issueKey: string,
): Promise<Section<string>> {
  const fromContext = context.extension?.project?.key;
  if (fromContext) return { ok: true, value: fromContext };
  const res = await fetchJson<{ fields?: { project?: { key?: string } } }>('Jira GET issue project', () =>
    api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=project`, jsonHeaders),
  );
  if (!res.ok) return res;
  const key = res.value.fields?.project?.key;
  return key ? { ok: true, value: key } : { ok: false, error: `No project found for ${issueKey}` };
}

/**
 * The demo incident recorded for the project. When Jira answers 404 (the
 * issue was deleted) the record is dropped so the demo can be loaded again;
 * any other answer keeps the record, so a transient error never duplicates it.
 */
async function existingDemo(projectKey: string): Promise<DemoRecord | null> {
  const record = await kvs.get<DemoRecord>(demoKey(projectKey));
  if (!record) return null;
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${record.issueKey}?fields=summary`, jsonHeaders);
  if (res.status === 404) {
    await kvs.delete(demoKey(projectKey));
    return null;
  }
  return record;
}

/**
 * Moves an issue to a Done-category status. Scopes: GET transitions read:jira-work,
 * POST transitions write:jira-work. Returns a warning when the workflow has no such transition.
 */
async function transitionToDone(key: string): Promise<string | null> {
  const list = await fetchJson<{ transitions?: Parameters<typeof doneTransition>[0] }>('Jira GET transitions', () =>
    api.asUser().requestJira(route`/rest/api/3/issue/${key}/transitions`, jsonHeaders),
  );
  if (!list.ok) return `${key} left in its initial status: ${list.error}`;
  const id = doneTransition(list.value.transitions ?? []);
  if (!id) return `${key} left in its initial status: the workflow offers no transition to a Done status`;
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/transitions`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ transition: { id } }),
  });
  return res.ok ? null : `${key} left in its initial status: transition HTTP ${res.status}`;
}

/** Confluence spaces the user can see; an error means Confluence is not installed for the app or not accessible. */
async function listSpaces(): Promise<Section<Array<{ id: string; key: string; name: string }>>> {
  const res = await fetchJson<{ results?: Array<{ id?: string | number; key?: string; name?: string }> }>(
    'Confluence GET spaces',
    () => api.asUser().requestConfluence(route`/wiki/api/v2/spaces?limit=${100}`, jsonHeaders),
  );
  if (!res.ok) return res;
  return {
    ok: true,
    value: (res.value.results ?? [])
      .filter((sp) => sp.id != null && sp.key)
      .map((sp) => ({ id: String(sp.id), key: sp.key!, name: sp.name ?? sp.key! }))
      .sort((x, y) => x.name.localeCompare(y.name)),
  };
}

resolver.define('getDemoOptions', async ({ context }): Promise<DemoOptions> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  try {
    const project = await projectKeyFor(context, issueKey);
    if (!project.ok) return project;
    const [existing, spaces] = await Promise.all([existingDemo(project.value), listSpaces()]);
    return {
      ok: true,
      value: {
        projectKey: project.value,
        existingIssueKey: existing?.issueKey ?? null,
        confluence: spaces.ok
          ? { available: true, spaces: spaces.value }
          : { available: false, reason: spaces.error },
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

/** Adds the dora-demo label (POST /wiki/rest/api/content/{id}/label, scope write:confluence-content); a warning on failure. */
async function addDemoLabel(id: string, title: string): Promise<string | null> {
  const res = await api.asUser().requestConfluence(route`/wiki/rest/api/content/${id}/label`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(demoLabelBody()),
  });
  return res.ok ? null : `Label ${DEMO_PAGE_LABEL} not added to "${title}": HTTP ${res.status}`;
}

type DemoPageOutcome = { id: string; outcome: 'created' | 'updated' | 'reused'; warning?: string };

/**
 * Creates a demo page and labels it dora-demo. When the space already has a
 * page with that title: if it has the label (created by an earlier load) its
 * content is replaced as a new version, so its times match the new incident;
 * otherwise it is reused as it is.
 * Scopes: write:page:confluence (create, update), read:page:confluence (find,
 * labels), write:confluence-content (add label).
 */
async function createDemoPage(spaceId: string, page: DemoPage): Promise<Section<DemoPageOutcome>> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      spaceId,
      status: 'current',
      title: page.title,
      body: { representation: 'storage', value: page.storage },
    }),
  });
  if (res.ok) {
    const id = String(((await res.json()) as { id?: string | number }).id ?? '');
    const warning = await addDemoLabel(id, page.title);
    return { ok: true, value: { id, outcome: 'created', ...(warning ? { warning } : {}) } };
  }
  const created = await failure(res, `Confluence create page "${page.title}"`);
  const existing = await fetchJson<{ results?: Array<{ id?: string | number; version?: { number?: number } }> }>(
    'Confluence GET pages',
    () => api.asUser().requestConfluence(route`/wiki/api/v2/pages?space-id=${spaceId}&title=${page.title}&limit=${1}`, jsonHeaders),
  );
  const found = existing.ok ? existing.value.results?.[0] : undefined;
  if (found?.id == null) return created;
  const id = String(found.id);

  const labels = await fetchJson<{ results?: Array<{ name?: string }> }>('Confluence GET page labels', () =>
    api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}/labels?limit=${100}`, jsonHeaders),
  );
  if (!labels.ok) return { ok: true, value: { id, outcome: 'reused', warning: labels.error } };
  if (!hasDemoLabel(labels.value.results ?? [])) return { ok: true, value: { id, outcome: 'reused' } };

  const version = found.version?.number;
  if (typeof version !== 'number') {
    return { ok: true, value: { id, outcome: 'reused', warning: `"${page.title}" has no version number; not updated` } };
  }
  const put = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}`, {
    method: 'PUT',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(demoPageUpdateBody(id, page, version)),
  });
  if (!put.ok) {
    const err = await failure(put, `Confluence update page "${page.title}"`);
    return { ok: true, value: { id, outcome: 'reused', warning: `${err.error}; the page was left as it was` } };
  }
  return { ok: true, value: { id, outcome: 'updated' } };
}

/**
 * "Load NovaBank demo scenario": in the project of the current issue, creates
 * the incident, 3 related issues and 4 timeline comments (times relative to
 * now), optionally 3 Confluence pages in a chosen space, then opens and
 * classifies the case and collects evidence. One demo incident per project.
 */
resolver.define('loadDemoScenario', async ({ payload, context }): Promise<DemoResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  const accountId: string | undefined = context.accountId;
  if (!accountId) return { ok: false, error: 'No accountId in resolver context' };
  const warnings: string[] = [];
  const notices: string[] = [];
  try {
    const project = await projectKeyFor(context, issueKey);
    if (!project.ok) return project;
    const projectKey = project.value;

    const existing = await existingDemo(projectKey);
    if (existing) return { ok: true, value: { issueKey: existing.issueKey, existing: true, notices, warnings } };

    // Issue types available in the project.
    const meta = await fetchJson<{ issueTypes?: IssueTypeMeta[] }>('Jira GET issue types', () =>
      api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`, jsonHeaders),
    );
    if (!meta.ok) return meta;
    let types = meta.value.issueTypes ?? [];
    // untranslatedName (English, independent of the UI language) picks Incident on a site
    // in another language. When the create metadata lacks it, take it from
    // GET /rest/api/3/issuetype (read:jira-work); on failure, names are used as they are.
    if (!types.some((ty) => ty.untranslatedName)) {
      const all = await fetchJson<Array<{ id?: string; untranslatedName?: string }>>('Jira GET all issue types', () =>
        api.asUser().requestJira(route`/rest/api/3/issuetype`, jsonHeaders),
      );
      if (all.ok) types = withUntranslatedNames(types, all.value);
    }
    const mainType = pickMainIssueType(types);
    const linkedType = pickIssueType(types, LINKED_TYPE_PREFERENCE);
    if (!mainType || !linkedType) return { ok: false, error: `No Incident, Security incident or Task issue type in project ${projectKey}` };

    // Priority Highest for the incident (GET /rest/api/3/priority, read:jira-work).
    const priorities = await fetchJson<Array<{ id?: string; name?: string }>>('Jira GET priorities', () =>
      api.asUser().requestJira(route`/rest/api/3/priority`, jsonHeaders),
    );
    const priorityId = priorities.ok ? findPriorityId(priorities.value, DEMO_PRIORITY_NAME) : null;
    if (!priorityId) {
      warnings.push(
        `Priority ${DEMO_PRIORITY_NAME} not set on the demo incident: ${priorities.ok ? 'no priority with that name' : priorities.error}`,
      );
    }

    // Incident + 3 related issues in one call; all times relative to now.
    const t = demoTimeline(new Date());
    const linkedTexts = demoLinkedIssues(t);
    const bulk = await api.asUser().requestJira(route`/rest/api/3/issue/bulk`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(demoIssueUpdates(projectKey, mainType.id, linkedType.id, t, priorityId)),
    });
    const created = (await bulk.json().catch(() => ({}))) as {
      issues?: Array<{ key: string }>;
      errors?: Array<{ failedElementNumber?: number; elementErrors?: { errorMessages?: string[]; errors?: Record<string, string> } }>;
    };
    const errorText = (e: NonNullable<typeof created.errors>[number]) =>
      [...(e.elementErrors?.errorMessages ?? []), ...Object.entries(e.elementErrors?.errors ?? {}).map(([k, v]) => `${k}: ${v}`)].join('; ');
    const mainError = created.errors?.find((e) => e.failedElementNumber === 0);
    const retryWithoutPriority = !!priorityId && isPriorityFieldError(mainError);
    if (!bulk.ok && !created.issues?.length && !retryWithoutPriority) {
      return { ok: false, error: `Jira bulk create: HTTP ${bulk.status} ${created.errors?.map(errorText).join(' | ') ?? ''}`.trim() };
    }
    if (mainError && !retryWithoutPriority) return { ok: false, error: `Could not create the demo incident: ${errorText(mainError)}` };
    created.errors
      ?.filter((e) => e.failedElementNumber !== 0)
      .forEach((e) => warnings.push(`Related issue ${e.failedElementNumber} not created: ${errorText(e)}`));
    // Successful issues come back in request order; the incident was element 0.
    const elements = createdElementNumbers(1 + linkedTexts.length, created.errors?.map((e) => e.failedElementNumber) ?? []);
    const createdKeys = (created.issues ?? []).map((i) => i.key);
    let newKey: string;
    let related: Array<{ key: string; element: number }>;
    if (retryWithoutPriority) {
      // The priority field is not on the create screen: create the incident alone without it
      // (POST /rest/api/3/issue, write:jira-work). Retrying the bulk would duplicate the related issues.
      warnings.push(`Priority ${DEMO_PRIORITY_NAME} not set on the demo incident: ${errorText(mainError!)}`);
      const single = await fetchJson<{ key?: string }>('Jira create demo incident', () =>
        api.asUser().requestJira(route`/rest/api/3/issue`, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: demoIncidentFields(projectKey, mainType.id, t) }),
        }),
      );
      if (!single.ok || !single.value.key) {
        return { ok: false, error: `Could not create the demo incident: ${single.ok ? 'no key returned' : single.error}` };
      }
      newKey = single.value.key;
      related = createdKeys.map((key, i) => ({ key, element: elements[i] }));
    } else {
      if (!createdKeys[0]) return { ok: false, error: 'Jira did not return the created incident' };
      newKey = createdKeys[0];
      related = createdKeys.slice(1).map((key, i) => ({ key, element: elements[i + 1] }));
    }
    const record: DemoRecord = { issueKey: newKey, createdAt: new Date().toISOString(), createdBy: accountId };
    await kvs.set(demoKey(projectKey), record);

    // Links (parallel), then the timeline comments in order.
    const links = await Promise.all(
      related.map((r) =>
        api.asUser().requestJira(route`/rest/api/3/issueLink`, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: { name: 'Relates' }, inwardIssue: { key: newKey }, outwardIssue: { key: r.key } }),
        }),
      ),
    );
    links.forEach((l, i) => {
      if (!l.ok) warnings.push(`Link ${newKey} relates to ${related[i].key} failed: HTTP ${l.status}`);
    });
    for (const text of demoComments(t)) {
      const c = await addIssueComment(newKey, text);
      if (!c.ok) warnings.push(c.error);
    }
    // The related issues' texts name NBOPS-1: point them at the incident just created
    // (PUT /rest/api/3/issue/{key}, write:jira-work).
    const relinked = await Promise.all(
      related.map(async (r) => {
        const description = descriptionWithIncidentKey(linkedTexts[r.element - 1], newKey);
        if (!description) return null;
        const res = await api.asUser().requestJira(route`/rest/api/3/issue/${r.key}`, {
          method: 'PUT',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: { description } }),
        });
        return res.ok ? null : `${r.key} description still names NBOPS-1: HTTP ${res.status}`;
      }),
    );
    relinked.forEach((w) => {
      if (w) warnings.push(w);
    });
    // PAY-1 and PAY-2 are done; PAY-3 stays in its initial status.
    const moved = await Promise.all(
      related.map((r) => (linkedTexts[r.element - 1]?.done ? transitionToDone(r.key) : Promise.resolve(null))),
    );
    moved.forEach((w) => {
      if (w) warnings.push(w);
    });

    // Confluence pages in the chosen space (optional).
    let spaceKey: string | undefined;
    const spaceId = (payload as { spaceId?: unknown } | undefined)?.spaceId;
    if (typeof spaceId === 'string' && /^\d+$/.test(spaceId)) {
      const space = await fetchJson<{ key?: string }>('Confluence GET space', () =>
        api.asUser().requestConfluence(route`/wiki/api/v2/spaces/${spaceId}`, jsonHeaders),
      );
      if (space.ok && space.value.key) {
        spaceKey = space.value.key;
        const demoPageList = demoPages(t);
        const pages = await Promise.all(demoPageList.map((pg) => createDemoPage(spaceId, pg)));
        pages.forEach((pg, i) => {
          if (!pg.ok) return void warnings.push(pg.error);
          if (pg.value.warning) warnings.push(pg.value.warning);
          const title = demoPageList[i].title;
          if (pg.value.outcome === 'updated') notices.push(`Updated demo page (new version): ${title}`);
          if (pg.value.outcome === 'reused') notices.push(`Reused existing page: ${title} (not labelled ${DEMO_PAGE_LABEL}, left unchanged)`);
        });
      } else {
        warnings.push(`Confluence space ${spaceId} could not be read; pages were not created`);
      }
    }

    // Open and classify the case with the scenario's times, then collect evidence.
    const now = new Date();
    const opened = openCase({
      issueKey: newKey,
      awarenessAt: t.alertAt.toISOString(),
      entity: entityFromEnv(),
      entityIncidentCode: `NB-${newKey}`,
      now,
    });
    const classified = classifyAsMajor(opened, {
      criteria: DEMO_CLASSIFICATION.criteria,
      rationale: DEMO_CLASSIFICATION.rationale,
      decidedBy: accountId,
      classifiedMajorAt: t.declaredMajorAt.toISOString(),
      now,
    });
    await kvs.set(caseKey(newKey), spaceKey ? { ...classified, runbookSpaceKey: spaceKey } : classified);

    const evidence = await collectEvidenceFor(newKey, accountId);
    if (!evidence.ok) warnings.push(`Evidence: ${evidence.error}`);
    else if (spaceKey && !evidence.value.items.some((e) => e.source === 'confluence-page')) {
      warnings.push('The new Confluence pages are not in search yet; click Refresh evidence on the demo incident in a minute.');
    }
    return { ok: true, value: { issueKey: newKey, existing: false, notices, warnings } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

export const handler = resolver.getDefinitions();

