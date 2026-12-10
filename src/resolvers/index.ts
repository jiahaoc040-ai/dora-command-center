import Resolver from '@forge/resolver';
import api, { route, type APIResponse } from '@forge/api';
import type { PanelData, Section, IncidentInfo, RunbookLink } from '../shared/types';

/** Name of the optional Jira custom field (matched case-insensitively). */
const MAJOR_CLASSIFIED_FIELD_NAME = 'major classified at';
/** Confluence space key that holds runbooks. Set with: forge variables set RUNBOOK_SPACE_KEY OPS */
const SPACE_KEY_ENV = 'RUNBOOK_SPACE_KEY';

const resolver = new Resolver();

async function failure(res: APIResponse, what: string): Promise<{ ok: false; error: string }> {
  // Keep the body: scope errors (401/403) explain which scope is missing.
  const body = (await res.text()).slice(0, 500);
  console.error(`${what} failed`, res.status, body);
  return { ok: false, error: `${what}: HTTP ${res.status} ${body}` };
}

async function getIncident(issueKey: string): Promise<Section<IncidentInfo>> {
  // expand=names returns { fieldId: displayName } so we can find the custom field by
  // its name without a second call to /rest/api/3/field. Scope: read:jira-work.
  const res = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${issueKey}?expand=names`, {
      headers: { Accept: 'application/json' },
    });
  if (!res.ok) return failure(res, 'Jira GET issue');

  const issue = (await res.json()) as {
    key: string;
    fields: Record<string, unknown> & {
      summary: string;
      created: string;
      priority?: { name?: string } | null;
    };
    names?: Record<string, string>;
  };

  const fieldId = Object.entries(issue.names ?? {}).find(
    ([, name]) => name.trim().toLowerCase() === MAJOR_CLASSIFIED_FIELD_NAME,
  )?.[0];
  const rawClassified = fieldId ? issue.fields[fieldId] : undefined;

  return {
    ok: true,
    value: {
      key: issue.key,
      summary: issue.fields.summary,
      created: issue.fields.created,
      priority: issue.fields.priority?.name ?? null,
      majorClassifiedFieldId: fieldId ?? null,
      majorClassifiedAt: typeof rawClassified === 'string' ? rawClassified : null,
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

resolver.define('getPanelData', async ({ context }): Promise<PanelData> => {
  const issueKey: string | undefined = context.extension?.issue?.key;
  if (!issueKey) {
    const error = 'No issue in context (is this running in jira:issuePanel?)';
    return { incident: { ok: false, error }, runbooks: { ok: false, error } };
  }
  // Independent sections: a Confluence failure must not hide the incident data.
  const [incident, runbooks] = await Promise.all([
    getIncident(issueKey).catch((e: unknown) => ({ ok: false as const, error: String(e) })),
    getRunbooks().catch((e: unknown) => ({ ok: false as const, error: String(e) })),
  ]);
  return { incident, runbooks };
});

export const handler = resolver.getDefinitions();
