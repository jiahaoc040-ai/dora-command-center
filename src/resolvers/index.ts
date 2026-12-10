import Resolver from '@forge/resolver';
import api, { route, type APIResponse } from '@forge/api';
import { kvs } from '@forge/kvs';
import type { CaseResult, PanelData, Section, IncidentInfo, RunbookLink } from '../shared/types';
import {
  caseKey,
  classifyAsMajor,
  isRegulatoryCase,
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

async function getRunbooks(): Promise<Section<RunbookLink[]>> {
  const spaceKey = process.env[SPACE_KEY_ENV];
  if (!spaceKey) {
    return { ok: false, error: `Variable ${SPACE_KEY_ENV} is not set (forge variables set ${SPACE_KEY_ENV} <KEY>)` };
  }
  // Space keys are alphanumeric; personal spaces start with "~". Validate before putting it in CQL.
  if (!/^~?[A-Za-z0-9_-]+$/.test(spaceKey)) {
    return { ok: false, error: `${SPACE_KEY_ENV} "${spaceKey}" is not a valid space key` };
  }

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

async function getRegulatoryCase(issueKey: string): Promise<Section<RegulatoryCase | null>> {
  const stored = await kvs.get<unknown>(caseKey(issueKey));
  if (stored === undefined || stored === null) return { ok: true, value: null };
  if (!isRegulatoryCase(stored)) {
    return { ok: false, error: `Stored regulatory case for ${issueKey} has an unexpected shape` };
  }
  return { ok: true, value: stored };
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
    };
  }
  // Independent sections: one failure must not hide the others.
  const [incident, regulatoryCase, runbooks] = await Promise.all([
    getIncident(issueKey).catch((e: unknown) => ({ ok: false as const, error: String(e) })),
    getRegulatoryCase(issueKey).catch((e: unknown) => ({ ok: false as const, error: String(e) })),
    getRunbooks().catch((e: unknown) => ({ ok: false as const, error: String(e) })),
  ]);
  return { incident, regulatoryCase, runbooks };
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

export const handler = resolver.getDefinitions();
