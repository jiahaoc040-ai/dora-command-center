/**
 * Wiring test for the collectEvidence resolver with @forge/api, @forge/kvs and
 * @forge/resolver mocked. The transformation itself is covered in
 * domain/evidence.test.ts; this checks the gate, fetch fan-out, partial
 * failure and the KVS overwrite rules.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
const definitions = new Map<string, (req: { payload?: unknown; context: unknown }) => Promise<unknown>>();
/** path -> [status, body]; anything missing is a 404. */
let responses: Record<string, [number, unknown]> = {};
const requested: string[] = [];

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (k: string) => store.get(k)),
    set: vi.fn(async (k: string, v: unknown) => void store.set(k, v)),
  },
}));

vi.mock('@forge/resolver', () => ({
  default: class {
    define(name: string, fn: (req: { payload?: unknown; context: unknown }) => Promise<unknown>) {
      definitions.set(name, fn);
    }
    getDefinitions() {
      return () => undefined;
    }
  },
}));

vi.mock('@forge/api', () => {
  const respond = async (r: { value: string }) => {
    requested.push(r.value);
    const path = r.value.split('?')[0];
    const [status, body] = responses[path] ?? [404, { errorMessages: ['not found'] }];
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
  const route = (strings: TemplateStringsArray, ...values: unknown[]) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), ''),
  });
  const client = { requestJira: respond, requestConfluence: respond };
  return { default: { asUser: () => client, asApp: () => client }, route };
});

const SITE = 'https://novabank.atlassian.net';
const context = { accountId: 'acc-123', extension: { issue: { key: 'NBOPS-1' } } };
const classifiedCase = {
  issueKey: 'NBOPS-1',
  entityIncidentCode: 'NB-NBOPS-1',
  entity: { name: 'NovaBank', lei: '', type: 'credit-institution', memberState: 'DE' },
  awarenessAt: '2026-12-12T08:00:00.000Z',
  classifiedMajorAt: '2026-12-12T08:30:00.000Z',
  classification: {
    criteria: ['clients-transactions'],
    decidedBy: 'acc-123',
    decidedAt: '2026-12-12T08:30:00.000Z',
    rationale: 'Card payments down',
  },
};

const text = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });

function happyResponses(): Record<string, [number, unknown]> {
  return {
    '/rest/api/3/issue/NBOPS-1': [200, {
      key: 'NBOPS-1',
      self: `${SITE}/rest/api/3/issue/10001`,
      fields: {
        summary: 'Card payments failing',
        description: text('Timeouts'),
        issuelinks: [{ type: { outward: 'relates to', inward: 'relates to' }, outwardIssue: { key: 'PAY-1' } }],
      },
    }],
    '/rest/api/3/issue/NBOPS-1/comment': [200, {
      total: 1,
      comments: [{ id: '20001', self: `${SITE}/rest/api/3/issue/10001/comment/20001`, author: { displayName: 'Jonas' }, body: text('On it'), created: '2026-12-12T08:15:00.000+0000' }],
    }],
    '/rest/api/3/issue/PAY-1': [200, { key: 'PAY-1', fields: { summary: 'Gateway', status: { name: 'Open' }, description: text('Latency') } }],
    '/wiki/rest/api/search': [200, {
      _links: { base: `${SITE}/wiki` },
      results: [{ excerpt: 'Steps', content: { id: '98001', title: 'Card Runbook', _links: { webui: '/spaces/PAYENG/pages/98001' } } }],
    }],
  };
}

type Result = { ok: boolean; error?: string; value?: { items: Array<{ id: string; source: string }>; warnings: unknown[]; collectedBy: string; collectedAt: string } };

async function collect(ctx: unknown = context): Promise<Result> {
  return (await definitions.get('collectEvidence')!({ context: ctx })) as Result;
}

beforeEach(async () => {
  store.clear();
  requested.length = 0;
  responses = happyResponses();
  process.env.RUNBOOK_SPACE_KEY = 'PAYENG';
  if (definitions.size === 0) await import('./index');
});

describe('collectEvidence resolver', () => {
  it('refuses before the case is classified as major, and writes nothing', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, classification: undefined, classifiedMajorAt: undefined });
    const r = await collect();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/classified as major/);
    expect(store.has('evidence:NBOPS-1')).toBe(false);
    expect(requested).toEqual([]);
  });

  it('collects all four sources and stores { collectedAt, collectedBy, items } under evidence:{key}', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    const r = await collect();
    expect(r.ok).toBe(true);
    expect(r.value!.items.map((e) => `${e.id}:${e.source}`)).toEqual([
      'E1:jira-issue',
      'E2:jira-comment',
      'E3:jira-linked-issue',
      'E4:confluence-page',
    ]);
    expect(r.value!.collectedBy).toBe('acc-123');
    expect(store.get('evidence:NBOPS-1')).toEqual(r.value);
  });

  it('uses the CQL, limits and excerpt strategy from the spec', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    await collect();
    const search = requested.find((u) => u.startsWith('/wiki/rest/api/search'))!;
    expect(decodeURIComponent(search)).toContain('cql=space = "PAYENG" AND type = page ORDER BY lastmodified DESC');
    expect(search).toContain('limit=10');
    expect(search).toContain('excerpt=indexed_unescaped');
    expect(requested).toContain('/rest/api/3/issue/NBOPS-1/comment?orderBy=created&maxResults=50');
  });

  it('Confluence 403 is a warning; the Jira evidence is still stored', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    responses['/wiki/rest/api/search'] = [403, { message: 'Forbidden' }];
    const r = await collect();
    expect(r.ok).toBe(true);
    expect(r.value!.items).toHaveLength(3);
    expect(r.value!.warnings).toEqual([
      { source: 'confluence-page', message: 'Confluence search: HTTP 403 {"message":"Forbidden"}' },
    ]);
  });

  it('refresh overwrites the record with a new collectedAt', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    store.set('evidence:NBOPS-1', { collectedAt: '2026-01-01T00:00:00.000Z', collectedBy: 'old', items: [], warnings: [] });
    const r = await collect();
    const saved = store.get('evidence:NBOPS-1') as { collectedAt: string; items: unknown[] };
    expect(saved.collectedAt).toBe(r.value!.collectedAt);
    expect(saved.collectedAt).not.toBe('2026-01-01T00:00:00.000Z');
    expect(saved.items).toHaveLength(4);
  });

  it('when every source fails, keeps the previous snapshot and reports an error', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    const previous = { collectedAt: '2026-12-12T08:50:00.000Z', collectedBy: 'acc-123', items: [{ id: 'E1' }], warnings: [] };
    store.set('evidence:NBOPS-1', previous);
    responses = {};
    const r = await collect();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/No evidence could be collected/);
    expect(store.get('evidence:NBOPS-1')).toEqual(previous);
  });

  it('collectedBy comes from context only', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    const r = await collect({ ...context, accountId: undefined });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/accountId/);
  });
});
