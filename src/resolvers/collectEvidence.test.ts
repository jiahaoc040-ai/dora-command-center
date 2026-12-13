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
    // returnValue 'PREVIOUS' returns the replaced value, as storage.updateCase expects.
    set: vi.fn(async (k: string, v: unknown, opts?: { returnValue?: string }) => {
      const previous = store.get(k);
      store.set(k, v);
      return opts?.returnValue === 'PREVIOUS' && previous !== undefined ? { key: k, value: previous } : undefined;
    }),
    delete: vi.fn(async (k: string) => void store.delete(k)),
    transact: () => {
      const writes: Array<[string, unknown]> = [];
      const tx = {
        set: (k: string, v: unknown) => (writes.push([k, v]), tx),
        execute: async () => void writes.forEach(([k, v]) => store.set(k, v)),
      };
      return tx;
    },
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
        issuelinks: [
          {
            type: { outward: 'relates to', inward: 'relates to' },
            outwardIssue: { key: 'PAY-1', fields: { summary: 'SEPA DB connection pool exhausted' } },
          },
        ],
      },
    }],
    '/rest/api/3/issue/NBOPS-1/comment': [200, {
      total: 1,
      comments: [{ id: '20001', self: `${SITE}/rest/api/3/issue/10001/comment/20001`, author: { displayName: 'Jonas' }, body: text('On it'), created: '2026-12-12T08:15:00.000+0000' }],
    }],
    '/rest/api/3/issue/PAY-1': [200, { key: 'PAY-1', fields: { summary: 'Gateway', status: { name: 'Open' }, description: text('Latency') } }],
    '/wiki/rest/api/search': [200, {
      _links: { base: 'https://api.atlassian.com/ex/confluence/cloud-id/wiki' },
      results: [
        { excerpt: 'Steps', score: 5, content: { id: '98001', title: 'Card Runbook', _links: { webui: '/spaces/PAYENG/pages/98001' } } },
        { excerpt: 'Home', score: 9, content: { id: '90000', title: 'Payments Engineering', _links: { webui: '/spaces/PAYENG/overview' } } },
        { excerpt: '', score: 8, content: { id: '98100', title: '範本 - 會議記錄', _links: { webui: '/spaces/PAYENG/pages/98100' } } },
      ],
    }],
    '/wiki/api/v2/spaces': [200, { results: [{ id: '123', key: 'PAYENG', homepageId: '90000' }] }],
    '/wiki/api/v2/pages/98001': [200, {
      id: '98001',
      title: 'Card Runbook',
      body: { atlas_doc_format: { representation: 'atlas_doc_format', value: JSON.stringify(text('Restart the card gateway pods, then check the auth error rate.')) } },
    }],
  };
}

type Result = { ok: boolean; error?: string; value?: { items: Array<{ id: string; source: string; ref: string; url: string }>; warnings: unknown[]; collectedBy: string; collectedAt: string } };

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

  it('reads the status category of the incident and linked issues; the hashes are those of the same content without it', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    const before = (await collect()).value!.items as unknown as Array<{ id: string; contentHash: string }>;
    // the same content on a Chinese-language site, with status categories
    const [, issue] = responses['/rest/api/3/issue/NBOPS-1'] as [number, { fields: Record<string, unknown> }];
    issue.fields.status = { name: '開放', statusCategory: { key: 'new' } };
    responses['/rest/api/3/issue/PAY-1'] = [
      200,
      { key: 'PAY-1', fields: { summary: 'Gateway', status: { name: '完成', statusCategory: { key: 'done' } }, description: text('Latency') } },
    ];
    requested.length = 0;
    const after = (await collect()).value!.items as unknown as Array<{ id: string; contentHash: string; status?: string; statusCategory?: { key: string } }>;
    expect(requested.find((p) => p.startsWith('/rest/api/3/issue/NBOPS-1?'))).toMatch(/fields=[^&]*status/);
    expect(after[0]).toMatchObject({ id: 'E1', status: '開放', statusCategory: { key: 'new' } });
    expect(after[2]).toMatchObject({ id: 'E3', status: '完成', statusCategory: { key: 'done' } });
    expect(after.map((e) => [e.id, e.contentHash])).toEqual(before.map((e) => [e.id, e.contentHash]));
  });

  it('searches Confluence with keywords from the incident and linked summaries, ranked by relevance', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    await collect();
    const search = decodeURIComponent(requested.find((u) => u.startsWith('/wiki/rest/api/search'))!);
    expect(search).toContain(
      'cql=space = "PAYENG" AND type = page AND (text ~ "\\"card payments\\"" OR text ~ "\\"connection pool\\"" OR ' +
        'text ~ "SEPA" OR text ~ "DB" OR text ~ "exhausted" OR ' +
        'title ~ "Runbook" OR title ~ "Policy" OR title ~ "\\"Service Overview\\"")&',
    );
    expect(search).not.toContain('ORDER BY');
    expect(search).toContain('limit=30');
    expect(search).toContain('excerpt=indexed_unescaped');
    expect(requested).toContain('/wiki/api/v2/spaces?keys=PAYENG&limit=1');
    expect(requested).toContain('/rest/api/3/issue/NBOPS-1/comment?orderBy=created&maxResults=50');
  });

  it('drops the space homepage and template pages; links are site-relative', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    const r = await collect();
    const pages = r.value!.items.filter((e) => e.source === 'confluence-page');
    expect(pages.map((p) => p.ref)).toEqual(['98001']);
    expect(pages[0].url).toBe('/wiki/spaces/PAYENG/pages/98001');
    expect(requested).toContain('/wiki/api/v2/pages/98001?body-format=atlas_doc_format');
    expect(r.value!.items.every((e) => e.url.startsWith('/'))).toBe(true);
  });

  it('getPanelData repairs api.atlassian.com links in records stored before the fix', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    store.set('evidence:NBOPS-1', {
      collectedAt: '2026-12-12T08:50:00.000Z',
      collectedBy: 'acc-123',
      warnings: [],
      items: [
        { id: 'E1', source: 'jira-linked-issue', ref: 'PAY-1', url: 'https://api.atlassian.com/browse/PAY-1', title: 't', excerpt: 'x', capturedAt: 'x', contentHash: 'h' },
      ],
    });
    const data = (await definitions.get('getPanelData')!({ context })) as {
      evidence: { ok: boolean; value: { items: Array<{ url: string; contentHash: string }> } };
    };
    expect(data.evidence.value.items[0].url).toBe('/browse/PAY-1');
    expect(data.evidence.value.items[0].contentHash).toBe('h');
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

describe('no Confluence space configured', () => {
  const NOTE = 'No Confluence space is configured for this incident; Confluence pages were not collected.';

  it('no space on the case and RUNBOOK_SPACE_KEY unset: no Confluence request, one neutral warning, Jira evidence kept', async () => {
    delete process.env.RUNBOOK_SPACE_KEY;
    store.set('case:NBOPS-1', classifiedCase);
    const r = await collect();
    expect(r.ok).toBe(true);
    expect(requested.filter((u) => u.startsWith('/wiki/'))).toEqual([]);
    expect(r.value!.items.map((e) => `${e.id}:${e.source}`)).toEqual(['E1:jira-issue', 'E2:jira-comment', 'E3:jira-linked-issue']);
    expect(r.value!.warnings).toEqual([{ source: 'confluence-page', message: NOTE }]);
    expect(JSON.stringify(r.value!.warnings)).not.toMatch(/forge|RUNBOOK_SPACE_KEY/);
  });

  it('a space stored on the case is used without RUNBOOK_SPACE_KEY, as before', async () => {
    delete process.env.RUNBOOK_SPACE_KEY;
    store.set('case:NBOPS-1', { ...classifiedCase, runbookSpaceKey: 'PAYENG' });
    const r = await collect();
    expect(requested).toContain('/wiki/api/v2/spaces?keys=PAYENG&limit=1');
    expect(r.value!.items.map((e) => e.source)).toContain('confluence-page');
    expect(r.value!.warnings).toEqual([]);
  });

  it('RUNBOOK_SPACE_KEY set: unchanged, including an invalid key reported as before', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    expect((await collect()).value!.warnings).toEqual([]);
    process.env.RUNBOOK_SPACE_KEY = 'BAD KEY';
    requested.length = 0;
    const r = await collect();
    expect(requested.filter((u) => u.startsWith('/wiki/'))).toEqual([]);
    expect(r.value!.warnings).toEqual([
      { source: 'confluence-page', message: 'Could not look up the space homepage, so it is not excluded: RUNBOOK_SPACE_KEY "BAD KEY" is not a valid space key' },
      { source: 'confluence-page', message: 'RUNBOOK_SPACE_KEY "BAD KEY" is not a valid space key' },
    ]);
  });

  it('getPanelData makes no Confluence request and returns no runbooks', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    responses['/rest/api/3/issue/NBOPS-1'] = [200, { key: 'NBOPS-1', fields: { summary: 's', created: '2026-12-12T08:00:00.000+0000' } }];
    const data = (await definitions.get('getPanelData')!({ context })) as Record<string, unknown>;
    expect(requested.filter((u) => u.startsWith('/wiki/'))).toEqual([]);
    expect(data).not.toHaveProperty('runbooks');
  });
});

describe('confluence page bodies', () => {
  it('uses the full page body as the excerpt', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    const r = await collect();
    const page = r.value!.items.find((e) => e.source === 'confluence-page') as unknown as { excerpt: string };
    expect(page.excerpt).toBe('Restart the card gateway pods, then check the auth error rate.');
  });

  it('falls back to the search excerpt with a warning when the body cannot be read', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    delete responses['/wiki/api/v2/pages/98001'];
    const r = await collect();
    const page = r.value!.items.find((e) => e.source === 'confluence-page') as unknown as { excerpt: string };
    expect(page.excerpt).toBe('Steps');
    expect(r.value!.warnings).toEqual([
      expect.objectContaining({ source: 'confluence-page', ref: '98001', message: expect.stringMatching(/search excerpt used/) }),
    ]);
  });
});

describe('report resolvers', () => {
  type ReportRes = { ok: boolean; error?: string; value?: { versionId: string; draftedBy: string; createdBy?: string; body: { description: { status: string } } } | null };

  it('generateSkeleton refuses before evidence is collected', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    const r = (await definitions.get('generateSkeleton')!({ context })) as ReportRes;
    expect(r).toEqual({ ok: false, error: 'Collect evidence before drafting a report' });
  });

  it('generateSkeleton stores v1, appends it to the case, and getPanelData/getReport return it', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    await collect();
    const r = (await definitions.get('generateSkeleton')!({ context })) as ReportRes;
    expect(r.ok).toBe(true);
    expect(r.value).toMatchObject({ versionId: 'v1', draftedBy: 'skeleton-generator', createdBy: 'acc-123' });
    expect(r.value!.body.description.status).toBe('verified');
    expect(store.get('report:NBOPS-1:v1')).toEqual(r.value);
    expect((store.get('case:NBOPS-1') as { reportVersionIds: string[] }).reportVersionIds).toEqual(['v1']);

    const again = (await definitions.get('generateSkeleton')!({ context })) as ReportRes;
    expect(again.value!.versionId).toBe('v2');

    const data = (await definitions.get('getPanelData')!({ context })) as { report: ReportRes };
    expect(data.report.value!.versionId).toBe('v2');
    const latest = (await definitions.get('getReport')!({ context })) as ReportRes;
    expect(latest.value!.versionId).toBe('v2');
  });

  it('getReport returns null when nothing has been drafted', async () => {
    store.set('case:NBOPS-1', classifiedCase);
    expect(await definitions.get('getReport')!({ context })).toEqual({ ok: true, value: null });
  });
});
