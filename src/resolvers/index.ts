import Resolver from '@forge/resolver';
import api, { route, type APIResponse } from '@forge/api';
import { kvs } from '@forge/kvs';
import type {
  CaseResult,
  EvidenceResult,
  PanelData,
  ReportResult,
  Section,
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
import { generateSkeleton, validateReportDraft } from '../domain/report';
import { getEvidence, getLatestReport, getRegulatoryCase, saveReportVersion } from '../storage';
import {
  caseKey,
  panelState,
  classifyAsMajor,
  openCase,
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

/** RUNBOOK_SPACE_KEY, validated before it is put into CQL. */
function runbookSpaceKey(): Section<string> {
  const spaceKey = process.env[SPACE_KEY_ENV];
  if (!spaceKey) {
    return { ok: false, error: `Variable ${SPACE_KEY_ENV} is not set (forge variables set ${SPACE_KEY_ENV} <KEY>)` };
  }
  // Space keys are alphanumeric; personal spaces start with "~".
  if (!/^~?[A-Za-z0-9_-]+$/.test(spaceKey)) {
    return { ok: false, error: `${SPACE_KEY_ENV} "${spaceKey}" is not a valid space key` };
  }
  return { ok: true, value: spaceKey };
}

async function getRunbooks(): Promise<Section<RunbookLink[]>> {
  const key = runbookSpaceKey();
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
    api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description,issuelinks`, jsonHeaders),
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
async function fetchConfluencePages(keywords: string[]): Promise<Section<ConfluenceSearchResponse>> {
  const key = runbookSpaceKey();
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
async function fetchSpaceHomepageId(): Promise<Section<string | null>> {
  const key = runbookSpaceKey();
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
    };
  }
  // Independent sections: one failure must not hide the others.
  const [incident, regulatoryCase, runbooks, evidence] = await Promise.all([
    getIncident(issueKey).catch((e: unknown) => ({ ok: false as const, error: String(e) })),
    getRegulatoryCase(issueKey).catch((e: unknown) => ({ ok: false as const, error: String(e) })),
    getRunbooks().catch((e: unknown) => ({ ok: false as const, error: String(e) })),
    getEvidence(issueKey).catch((e: unknown) => ({ ok: false as const, error: String(e) })),
  ]);
  const report = regulatoryCase.ok
    ? await getLatestReport(issueKey, regulatoryCase.value).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
    : { ok: false as const, error: 'Regulatory case unavailable' };
  return { incident, regulatoryCase, runbooks, evidence, report };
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
 * evidence (domain/report.ts generateSkeleton), validated by the same rules as
 * agent drafts and stored as a new version.
 */
resolver.define('generateSkeleton', async ({ context }): Promise<ReportResult> => {
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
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
    const validated = validateReportDraft(generateSkeleton(c.value, ev.value.items), {
      regulatoryCase: c.value,
      evidenceIds: new Set(ev.value.items.map((e) => e.id)),
    });
    if (!validated.ok) return { ok: false, error: `Skeleton failed validation: ${validated.errors.join('; ')}` };
    const version = await saveReportVersion(issueKey, c.value, validated.body, 'skeleton-generator', context.accountId);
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
      const { criteria, rationale } = (payload ?? {}) as { criteria?: unknown; rationale?: unknown };
      const regulatoryCase = classifyAsMajor(existing.value, { criteria, rationale, decidedBy });
      await kvs.set(caseKey(issueKey), regulatoryCase);
      return { ok: true, value: regulatoryCase };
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
  const started = Date.now();
  const issueKey = issueKeyFromContext(context);
  if (!issueKey) return { ok: false, error: 'No issue in context (is this running in jira:issuePanel?)' };
  const collectedBy: string | undefined = context.accountId;
  if (!collectedBy) return { ok: false, error: 'No accountId in resolver context' };

  try {
    // Server-side gate: evidence only for cases classified as major.
    const existingCase = await getRegulatoryCase(issueKey);
    if (!existingCase.ok) return existingCase;
    if (panelState(existingCase.value) !== 'classified') {
      return { ok: false, error: 'Evidence can only be collected after the case is classified as major' };
    }

    // Round 1: independent sources in parallel.
    const [issue, comments, spaceHomepageId] = await Promise.all([
      fetchEvidenceIssue(issueKey),
      fetchComments(issueKey),
      fetchSpaceHomepageId(),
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
      fetchConfluencePages(keywords),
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
});

export const handler = resolver.getDefinitions();
