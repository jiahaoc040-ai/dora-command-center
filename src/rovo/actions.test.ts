/**
 * Rovo action handlers with @forge/api and @forge/kvs mocked: issue
 * resolution and authorization, structured errors, validation and storage.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCaseContext, saveReportDraft } from './actions';

const store = new Map<string, unknown>();
let browsable = new Set<string>();
let kvsFails = false;
/** GET /rest/api/3/myself as the user: an accountId, an HTTP status, or a thrown error (no user token). */
let myself: { accountId: string } | { status: number } | 'throw' = 'throw';

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (k: string) => {
      if (kvsFails) throw new Error('KVS unavailable');
      return store.get(k);
    }),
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

const issueIds: Record<string, string> = { 'NBOPS-1': '10001', 'SECRET-1': '20002' };
vi.mock('@forge/api', () => {
  const route = (strings: TemplateStringsArray, ...values: unknown[]) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), ''),
  });
  const requestJira = async (r: { value: string }) => {
    const key = /\/issue\/([^?]+)/.exec(r.value)?.[1] ?? '';
    const id = issueIds[key];
    return { ok: Boolean(id), status: id ? 200 : 404, json: async () => ({ id, key }) };
  };
  const asUserRequestJira = async (r: { value: string }) => {
    if (r.value !== '/rest/api/3/myself') throw new Error(`unexpected asUser call ${r.value}`);
    if (myself === 'throw') throw new Error('asUser is not available in this module');
    const m = myself;
    return 'accountId' in m
      ? { ok: true, status: 200, json: async () => ({ accountId: m.accountId, displayName: 'Me' }) }
      : { ok: false, status: m.status, json: async () => ({}) };
  };
  return {
    default: { asApp: () => ({ requestJira }), asUser: () => ({ requestJira: asUserRequestJira }) },
    route,
    authorize: () => ({
      onJira: async (checks: Array<{ issues: string[] }>) => [
        { permission: 'BROWSE_PROJECTS', issues: checks[0].issues.filter((i) => browsable.has(i)).map(Number) },
      ],
    }),
  };
});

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
const item = (id: string) => ({
  id,
  source: id === 'E1' ? 'jira-issue' : 'jira-comment',
  ref: id,
  url: '/browse/NBOPS-1',
  title: `Item ${id}`,
  excerpt: 'text',
  capturedAt: '2026-12-12T08:40:00.000Z',
  contentHash: 'h',
});
const evidence = {
  collectedAt: '2026-12-12T08:40:00.000Z',
  collectedBy: 'acc-123',
  items: ['E1', 'E2', 'E3', 'E4'].map(item),
  warnings: [],
};

/** The second handler argument as Forge passes it (Function arguments reference). */
const fnContext = (accountId: string) => ({
  installContext: 'ari:cloud:jira::site/7607d59e-650b-4c16-adcf-c19d17c915ac',
  principal: { accountId },
});

const inContext = (extra: Record<string, unknown> = {}) => ({
  ...extra,
  context: { jira: { issueKey: 'NBOPS-1', url: 'https://novabank.atlassian.net/browse/NBOPS-1' } },
});
const example = readFileSync(
  join(__dirname, '..', '..', 'skills', 'dora-report-skill', 'references', 'example-report.json'),
  'utf8',
);
const intermediateExample = readFileSync(
  join(__dirname, '..', '..', 'skills', 'dora-report-skill', 'references', 'example-intermediate-report.json'),
  'utf8',
);
const initialSubmission = {
  versionId: 'v1',
  versionHash: 'a'.repeat(64),
  regulatorReference: 'BaFin-2026-0042',
  submittedAt: '2026-12-12T11:00:00.000Z',
  submittedBy: 'acc-submitter',
  submissionHash: 'b'.repeat(64),
  kind: 'initial',
};

beforeEach(() => {
  store.clear();
  browsable = new Set();
  kvsFails = false;
  myself = 'throw';
  store.set('case:NBOPS-1', classifiedCase);
  store.set('evidence:NBOPS-1', evidence);
});

describe('get-case-context', () => {
  it('returns the context for the issue in context, ignoring the LLM issueKey', async () => {
    const r = (await getCaseContext(inContext({ issueKey: 'SECRET-1' }))) as { ok: boolean; issueKey: string; evidence: { items: unknown[] } };
    expect(r.ok).toBe(true);
    expect(r.issueKey).toBe('NBOPS-1');
    expect(r.evidence.items).toHaveLength(4);
  });

  it('NO_ISSUE without context or input', async () => {
    expect(await getCaseContext({ context: {} })).toMatchObject({ ok: false, errorCode: 'NO_ISSUE' });
  });

  it('input fallback is refused without BROWSE_PROJECTS', async () => {
    expect(await getCaseContext({ issueKey: 'SECRET-1' })).toMatchObject({ ok: false, errorCode: 'FORBIDDEN' });
    expect(await getCaseContext({ issueKey: 'NOPE-1' })).toMatchObject({ ok: false, errorCode: 'FORBIDDEN' });
  });

  it('input fallback works with BROWSE_PROJECTS', async () => {
    browsable.add('10001');
    expect(await getCaseContext({ issueKey: 'NBOPS-1' })).toMatchObject({ ok: true, issueKey: 'NBOPS-1' });
  });

  it('structured errors for a missing case or evidence', async () => {
    store.delete('evidence:NBOPS-1');
    expect(await getCaseContext(inContext())).toMatchObject({ ok: false, errorCode: 'EVIDENCE_NOT_COLLECTED' });
    store.delete('case:NBOPS-1');
    expect(await getCaseContext(inContext())).toMatchObject({ ok: false, errorCode: 'CASE_NOT_OPEN' });
  });

  it('storage failures become INTERNAL_ERROR, never a throw', async () => {
    kvsFails = true;
    expect(await getCaseContext(inContext())).toMatchObject({ ok: false, errorCode: 'INTERNAL_ERROR', message: 'KVS unavailable' });
  });
});

describe('save-report-draft', () => {
  it('validates, stores report:{key}:v1 and appends it to the case', async () => {
    const r = (await saveReportDraft(inContext({ reportJson: example }), fnContext('acc-9'))) as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, issueKey: 'NBOPS-1', versionId: 'v1', counts: { verified: 7, inferred: 1, unknown: 2 } });
    const stored = store.get('report:NBOPS-1:v1') as {
      draftedBy: string;
      createdBy: string;
      requestedBy: string;
      body: { incidentReferenceCode: { value: string } };
    };
    expect(stored.draftedBy).toBe('rovo-agent');
    expect(stored.createdBy).toBe('acc-9');
    expect(stored.requestedBy).toBe('acc-9');
    expect(stored.body.incidentReferenceCode.value).toBe('NB-NBOPS-1');
    expect((store.get('case:NBOPS-1') as { reportVersionIds: string[] }).reportVersionIds).toEqual(['v1']);
  });

  it('SCHEMA_INVALID with errors, nothing stored', async () => {
    const bad = JSON.parse(example);
    bad.description.evidenceIds = ['E42'];
    const r = await saveReportDraft(inContext({ reportJson: JSON.stringify(bad) }), fnContext('acc-9'));
    expect(r).toMatchObject({ ok: false, errorCode: 'SCHEMA_INVALID' });
    expect((r as { errors: string[] }).errors[0]).toMatch(/E42/);
    expect(store.has('report:NBOPS-1:v1')).toBe(false);
  });

  it('SCHEMA_INVALID when reportJson is missing', async () => {
    expect(await saveReportDraft(inContext(), fnContext('acc-9'))).toMatchObject({ ok: false, errorCode: 'SCHEMA_INVALID' });
  });

  it('refuses before classification', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, classification: undefined, classifiedMajorAt: undefined });
    expect(await saveReportDraft(inContext({ reportJson: example }), fnContext('acc-9'))).toMatchObject({
      ok: false,
      errorCode: 'CASE_NOT_CLASSIFIED',
    });
  });

  it('USER_UNKNOWN when /myself fails and the context has no accountId; logs the source only', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const payload = inContext({ reportJson: example });
    for (const ctx of [undefined, {}, { principal: {} }, { principal: { accountId: '' } }]) {
      expect(await saveReportDraft(payload, ctx as never)).toMatchObject({ ok: false, errorCode: 'USER_UNKNOWN' });
    }
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes('context keys'))).toBe(false);
    expect(lines).toContain(
      'save-report-draft: caller source=none (myself failed: asUser is not available in this module; no accountId in context)',
    );
    expect(lines.join('\n')).not.toContain('NBOPS-1');
    expect(store.has('report:NBOPS-1:v1')).toBe(false);
    log.mockRestore();
  });
  it('FORBIDDEN only for a permission failure on an input issueKey', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const r = await saveReportDraft({ issueKey: 'SECRET-1', reportJson: example }, fnContext('acc-9'));
    expect(r).toMatchObject({ ok: false, errorCode: 'FORBIDDEN' });
    expect(log).toHaveBeenCalledWith(
      'save-report-draft: FORBIDDEN (BROWSE_PROJECTS check failed for input issueKey SECRET-1)',
    );
    log.mockRestore();
  });

  it('works with the documented Jira issue payload (numeric issueKey, issue from the URL)', async () => {
    const payload = {
      reportJson: example,
      context: {
        cloudId: '7607d59e-650b-4c16-adcf-c19d17c915ac',
        moduleKey: 'save-report-draft',
        jira: { url: 'https://novabank.atlassian.net/browse/NBOPS-1', resourceType: 'issue', issueKey: 1, issueId: 10001, projectKey: 'NBOPS' },
      },
    };
    expect(await saveReportDraft(payload, fnContext('acc-9'))).toMatchObject({ ok: true, versionId: 'v1' });
  });
});

describe('caller identity', () => {
  const forged = (extra: Record<string, unknown> = {}) => ({
    reportJson: example,
    accountId: 'acc-forged',
    requestedBy: 'acc-forged',
    principal: { accountId: 'acc-forged' },
    context: {
      accountId: 'acc-forged',
      principal: { accountId: 'acc-forged' },
      jira: { issueKey: 'NBOPS-1', url: 'https://novabank.atlassian.net/browse/NBOPS-1' },
    },
    ...extra,
  });
  const requestedBy = () => (store.get('report:NBOPS-1:v1') as { requestedBy: string }).requestedBy;
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('/myself is the primary source, even when the context has another id', async () => {
    myself = { accountId: 'acc-me' };
    expect(await saveReportDraft(forged(), fnContext('acc-context'))).toMatchObject({ ok: true });
    expect(requestedBy()).toBe('acc-me');
    expect(log).toHaveBeenCalledWith('save-report-draft: caller source=myself');
  });

  it('falls back to context.principal.accountId when /myself fails', async () => {
    myself = { status: 401 };
    expect(await saveReportDraft(forged(), fnContext('acc-context'))).toMatchObject({ ok: true });
    expect(requestedBy()).toBe('acc-context');
    expect(log).toHaveBeenCalledWith('save-report-draft: caller source=context.principal (myself failed: HTTP 401)');
  });

  it('then context.accountId (second argument) when /myself throws', async () => {
    expect(await saveReportDraft(forged(), { accountId: 'acc-legacy' } as never)).toMatchObject({ ok: true });
    expect(requestedBy()).toBe('acc-legacy');
    expect(log).toHaveBeenCalledWith(
      'save-report-draft: caller source=context.accountId (myself failed: asUser is not available in this module)',
    );
  });

  it('accountIds in the inputs or payload.context are always ignored', async () => {
    expect(await saveReportDraft(forged(), {} as never)).toMatchObject({ ok: false, errorCode: 'USER_UNKNOWN' });
    expect(store.has('report:NBOPS-1:v1')).toBe(false);
    myself = { accountId: 'acc-me' };
    await saveReportDraft(forged(), {} as never);
    expect(requestedBy()).toBe('acc-me');
  });
});


describe('intermediate report', () => {
  it('get-case-context: initial submission and nextReport', async () => {
    expect(await getCaseContext(inContext())).toMatchObject({ ok: true, initialSubmission: null, nextReport: 'initial' });
    store.set('case:NBOPS-1', { ...classifiedCase, reportVersionIds: ['v1'], submissions: [initialSubmission] });
    expect(await getCaseContext(inContext())).toMatchObject({
      ok: true,
      initialSubmission: { versionId: 'v1', regulatorReference: 'BaFin-2026-0042', submittedAt: '2026-12-12T11:00:00.000Z' },
      nextReport: 'intermediate',
      deadlines: { intermediate: '2026-12-15T11:00:00.000Z', intermediateBasis: 'submitted' },
    });
  });

  it('save-report-draft accepts kind intermediate and stores it with the backend fields', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, reportVersionIds: ['v1'], submissions: [initialSubmission] });
    const r = await saveReportDraft(inContext({ reportJson: intermediateExample, kind: 'intermediate' }), fnContext('acc-9'));
    expect(r).toMatchObject({ ok: true, kind: 'intermediate', versionId: 'v2', counts: { verified: 7, inferred: 2, unknown: 8 } });
    const stored = store.get('report:NBOPS-1:v2') as { kind: string; body: Record<string, { value: unknown; evidenceIds: string[] }> };
    expect(stored.kind).toBe('intermediate');
    // 3.1 from the submission record, not the example's value
    expect(stored.body.competentAuthorityReference).toMatchObject({ value: 'BaFin-2026-0042', evidenceIds: ['submission:v1'] });
    expect(stored.body.duration.value).toBe('00:01:45');
    expect((store.get('case:NBOPS-1') as { reportVersionIds: string[] }).reportVersionIds).toEqual(['v1', 'v2']);
  });

  it('the kind may also come from the report JSON alone', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, submissions: [initialSubmission] });
    expect(await saveReportDraft(inContext({ reportJson: intermediateExample, kind: '' }), fnContext('acc-9'))).toMatchObject({
      ok: true,
      kind: 'intermediate',
    });
  });

  it('INITIAL_NOT_SUBMITTED before the initial notification is submitted, nothing stored', async () => {
    for (const payload of [{ reportJson: intermediateExample, kind: 'intermediate' }, { reportJson: intermediateExample }]) {
      expect(await saveReportDraft(inContext(payload), fnContext('acc-9'))).toMatchObject({
        ok: false,
        errorCode: 'INITIAL_NOT_SUBMITTED',
      });
    }
    expect(store.has('report:NBOPS-1:v1')).toBe(false);
  });

  it('SCHEMA_INVALID when the kind input contradicts the report JSON', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, submissions: [initialSubmission] });
    const r = await saveReportDraft(inContext({ reportJson: example, kind: 'intermediate' }), fnContext('acc-9'));
    expect(r).toMatchObject({ ok: false, errorCode: 'SCHEMA_INVALID' });
    expect((r as { errors: string[] }).errors[0]).toMatch(/does not match/);
  });
});
