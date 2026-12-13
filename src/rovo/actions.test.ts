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
    criteria: ['clients-transactions', 'geographical-spread'],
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
    expect(r).toMatchObject({
      ok: false,
      errorCode: 'SCHEMA_INVALID',
      fieldErrors: [
        { field: '2.4 description.evidenceIds', problem: '"E42" is not in the evidence registry', fix: 'Cite only evidence ids from get-case-context: E1, E2, E3, E4.' },
      ],
    });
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
    // Classified on clients/transactions and geographical spread: 3.18 and 3.19 are required
    // (unknown in the example); 3.20 (data losses) is not applicable and not counted.
    expect(r).toMatchObject({ ok: true, kind: 'intermediate', versionId: 'v2', counts: { verified: 7, inferred: 2, unknown: 7 } });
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
    expect(r).toMatchObject({ ok: false, errorCode: 'SCHEMA_INVALID', fieldErrors: [{ field: 'kind' }] });
    expect((r as { message: string }).message).toMatch(/^Draft NOT saved\. Fix: kind: the input kind "intermediate" does not match/);
  });
});

describe('save-report-draft: backend fields optional (2.1, 2.2, 2.3, 2.5; 3.1, 3.15)', () => {
  const BACKEND = ['incidentReferenceCode', 'detectedAt', 'classifiedMajorAt', 'classificationCriteria'];
  const stored = (v = 'v1') => (store.get(`report:NBOPS-1:${v}`) as { body: Record<string, { value: unknown }> }).body;

  it('saves an initial draft without them; the backend fills them in', async () => {
    const d = JSON.parse(example);
    for (const k of BACKEND) delete d[k];
    expect(await saveReportDraft(inContext({ reportJson: JSON.stringify(d) }), fnContext('acc-9'))).toMatchObject({ ok: true, versionId: 'v1' });
    expect(stored().incidentReferenceCode.value).toBe('NB-NBOPS-1');
    expect(stored().detectedAt.value).toBe('2026-12-12T08:00:00.000Z');
    expect(stored().classifiedMajorAt.value).toBe('2026-12-12T08:30:00.000Z');
    expect(stored().classificationCriteria.value).toEqual(['clients-transactions', 'geographical-spread']);
  });

  it('when present, whatever their shape, they are overwritten', async () => {
    const d = JSON.parse(example);
    Object.assign(d, { incidentReferenceCode: 'X-1', detectedAt: null, classifiedMajorAt: { value: 'yesterday' }, classificationCriteria: ['made-up'] });
    expect(await saveReportDraft(inContext({ reportJson: JSON.stringify(d) }), fnContext('acc-9'))).toMatchObject({ ok: true, versionId: 'v1' });
    expect(stored().incidentReferenceCode.value).toBe('NB-NBOPS-1');
    expect(stored().classificationCriteria.value).toEqual(['clients-transactions', 'geographical-spread']);
  });

  it('saves an intermediate draft without 3.1 and 3.15', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, reportVersionIds: ['v1'], submissions: [initialSubmission] });
    const d = JSON.parse(intermediateExample);
    delete d.competentAuthorityReference;
    delete d.duration;
    expect(await saveReportDraft(inContext({ reportJson: JSON.stringify(d), kind: 'intermediate' }), fnContext('acc-9'))).toMatchObject({
      ok: true,
      versionId: 'v2',
    });
    expect(stored('v2').competentAuthorityReference.value).toBe('BaFin-2026-0042');
    expect(stored('v2').duration.value).toBe('00:01:45');
  });
});

describe('save-report-draft: response shape', () => {
  it('a field error: Draft NOT saved, with field, problem and fix', async () => {
    const d = JSON.parse(example);
    d.otherInformation = { value: 'Card scheme informed.', evidenceIds: ['E2'], status: 'inferred' };
    const r = await saveReportDraft(inContext({ reportJson: JSON.stringify(d) }), fnContext('acc-9'));
    expect(r).toEqual({
      ok: false,
      errorCode: 'SCHEMA_INVALID',
      message:
        'Draft NOT saved. Fix: 2.10 otherInformation: cannot be inferred without a note. Correct these fields and send the corrected JSON once; do not send it again unchanged. Do not claim the draft was saved.',
      retryable: true,
      fieldErrors: [
        {
          field: '2.10 otherInformation',
          problem: 'cannot be inferred without a note',
          fix: 'Add a one-sentence note explaining the inference, or use status "unknown" with value null and evidenceIds [].',
        },
      ],
    });
    expect(store.has('report:NBOPS-1:v1')).toBe(false);
  });

  it('a missing agent field names its Annex number and how to add it', async () => {
    const d = JSON.parse(example);
    delete d.bcpActivated;
    const r = (await saveReportDraft(inContext({ reportJson: JSON.stringify(d) }), fnContext('acc-9'))) as { fieldErrors: unknown[] };
    expect(r.fieldErrors).toEqual([
      {
        field: '2.9 bcpActivated',
        problem: 'is missing',
        fix: 'Add the field as { "value", "evidenceIds", "status" }; if the evidence does not support a value, use status "unknown" with value null and evidenceIds [].',
      },
    ]);
  });

  it('every other failure also says Draft NOT saved, with empty fieldErrors', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, classification: undefined, classifiedMajorAt: undefined });
    expect(await saveReportDraft(inContext({ reportJson: example }), fnContext('acc-9'))).toEqual({
      ok: false,
      errorCode: 'CASE_NOT_CLASSIFIED',
      message:
        'Draft NOT saved. The case for NBOPS-1 is not classified as major yet. Do not call save-report-draft again; tell the user why. Do not claim the draft was saved.',
      fieldErrors: [],
      retryable: false,
    });
    const unknownUser = (await saveReportDraft(inContext({ reportJson: example }), undefined)) as { message: string; fieldErrors: unknown[] };
    expect(unknownUser.message).toMatch(/^Draft NOT saved\. .* Do not claim the draft was saved\.$/);
    expect(unknownUser.fieldErrors).toEqual([]);
  });

  it('success: ok true with the versionId', async () => {
    const r = (await saveReportDraft(inContext({ reportJson: example }), fnContext('acc-9'))) as Record<string, unknown>;
    expect(r.ok).toBe(true);
    expect(r.versionId).toBe('v1');
  });
});

describe('save-report-draft: duplicate saves', () => {
  const save = (reportJson: string, account = 'acc-9') => saveReportDraft(inContext({ reportJson }), fnContext(account));
  const versionIds = () => (store.get('case:NBOPS-1') as { reportVersionIds?: string[] }).reportVersionIds ?? [];

  it('the same content from the same user within 60 s of a successful save returns that save, no new version', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-12T09:00:00Z'), toFake: ['Date'] });
    try {
      expect(await save(example)).toMatchObject({ ok: true, versionId: 'v1' });
      vi.setSystemTime(new Date('2026-12-12T09:00:30Z'));
      for (let i = 0; i < 3; i++) {
        const r = (await save(example)) as Record<string, unknown>;
        expect(r).toMatchObject({ ok: true, duplicate: true, versionId: 'v1', issueKey: 'NBOPS-1', kind: 'initial' });
        expect(r.message).toMatch(/^Draft v1 \(.*\) was already saved .* no new version was created\./);
      }
      // key order does not make it new content
      const reordered = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(example)).reverse()));
      expect(await save(reordered)).toMatchObject({ ok: true, duplicate: true, versionId: 'v1' });
      expect(versionIds()).toEqual(['v1']);
      vi.setSystemTime(new Date('2026-12-12T09:01:00Z'));
      expect(await save(example)).toMatchObject({ ok: true, versionId: 'v2' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed call is not recorded: the same draft sent again is validated again, never DUPLICATE', async () => {
    const d = JSON.parse(example);
    d.otherInformation = { value: 'Card scheme informed.', evidenceIds: ['E2'], status: 'inferred' };
    expect(await save(JSON.stringify(d))).toMatchObject({ errorCode: 'SCHEMA_INVALID', retryable: true });
    expect(await save(JSON.stringify(d))).toMatchObject({ errorCode: 'SCHEMA_INVALID', retryable: true });
    d.otherInformation.note = 'E2 mentions a call with the card scheme.';
    expect(await save(JSON.stringify(d))).toMatchObject({ ok: true, versionId: 'v1' });
  });

  it('a platform failure is not recorded either: the same draft saves once storage is back', async () => {
    kvsFails = true;
    expect(await save(example)).toMatchObject({ ok: false, errorCode: 'INTERNAL_ERROR', retryable: false });
    kvsFails = false;
    expect(await save(example)).toMatchObject({ ok: true, versionId: 'v1' });
  });

  it('an old record without a versionId (written by a failed call before this fix) does not block', async () => {
    store.set('lastsave:NBOPS-1:acc-9', { hash: 'anything', at: new Date().toISOString() });
    expect(await save(example)).toMatchObject({ ok: true, versionId: 'v1' });
  });

  it('another user, or another kind input, is not a duplicate', async () => {
    expect(await save(example)).toMatchObject({ ok: true, versionId: 'v1' });
    expect(await save(example, 'acc-other')).toMatchObject({ ok: true, versionId: 'v2' });
    expect(await saveReportDraft(inContext({ reportJson: example, kind: 'initial' }), fnContext('acc-9'))).toMatchObject({ ok: true, versionId: 'v3' });
  });
});

describe('save-report-draft: DD-2 regression (initial draft without "kind")', () => {
  const noKind = () => {
    const { kind: _kind, ...rest } = JSON.parse(example) as Record<string, unknown>;
    return JSON.stringify(rest);
  };

  it('kind input "initial" and no "kind" in the JSON: saved as an initial notification', async () => {
    const r = await saveReportDraft(inContext({ reportJson: noKind(), kind: 'initial' }), fnContext('acc-9'));
    expect(r).toMatchObject({ ok: true, versionId: 'v1', kind: 'initial' });
    expect((store.get('report:NBOPS-1:v1') as { body: { kind: string } }).body.kind).toBe('initial');
  });

  it('no kind anywhere: initial by default, saved', async () => {
    expect(await saveReportDraft(inContext({ reportJson: noKind() }), fnContext('acc-9'))).toMatchObject({ ok: true, kind: 'initial' });
  });

  it('an invalid kind in the JSON without a kind input names the kind and how to fix it', async () => {
    const d = JSON.parse(example);
    d.kind = 'Initial';
    const r = await saveReportDraft(inContext({ reportJson: JSON.stringify(d) }), fnContext('acc-9'));
    expect(r).toMatchObject({
      ok: false,
      errorCode: 'SCHEMA_INVALID',
      retryable: true,
      fieldErrors: [{ field: 'kind', problem: 'the report\'s kind must be "initial" or "intermediate", not "Initial"' }],
    });
  });

  it('the DD-2 sequence: four identical calls give one version and no DUPLICATE or failure', async () => {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await saveReportDraft(inContext({ reportJson: noKind(), kind: 'initial' }), fnContext('acc-9')));
    expect(results[0]).toMatchObject({ ok: true, versionId: 'v1' });
    for (const r of results.slice(1)) expect(r).toMatchObject({ ok: true, duplicate: true, versionId: 'v1' });
    expect((store.get('case:NBOPS-1') as { reportVersionIds: string[] }).reportVersionIds).toEqual(['v1']);
  });
});

describe('save-report-draft: every failure is logged with its errorCode', () => {
  it('logs CASE_NOT_CLASSIFIED and EVIDENCE_NOT_COLLECTED (not logged before) and SCHEMA_INVALID', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      store.set('case:NBOPS-1', { ...classifiedCase, classification: undefined, classifiedMajorAt: undefined });
      await saveReportDraft(inContext({ reportJson: example }), fnContext('acc-9'));
      store.set('case:NBOPS-1', classifiedCase);
      store.delete('evidence:NBOPS-1');
      await saveReportDraft(inContext({ reportJson: example }), fnContext('acc-9'));
      store.set('evidence:NBOPS-1', evidence);
      await saveReportDraft(inContext({ reportJson: example, kind: 'intermediatee' }), fnContext('acc-9'));
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines).toContain('save-report-draft: CASE_NOT_CLASSIFIED on NBOPS-1');
      expect(lines).toContain('save-report-draft: EVIDENCE_NOT_COLLECTED on NBOPS-1');
      expect(lines).toContain('save-report-draft: SCHEMA_INVALID on NBOPS-1: kind');
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  });
});

describe('save-report-draft: fact-only fields (rehearsal: 3.31 "None" inferred was saved)', () => {
  it('3.31 inferred is rejected, nothing stored', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, reportVersionIds: ['v1'], submissions: [initialSubmission] });
    const d = JSON.parse(intermediateExample);
    d.otherAuthoritiesReported = { value: ['None'], evidenceIds: ['E1'], status: 'inferred', note: 'No evidence of reporting.' };
    const r = await saveReportDraft(inContext({ reportJson: JSON.stringify(d), kind: 'intermediate' }), fnContext('acc-9'));
    expect(r).toMatchObject({
      ok: false,
      errorCode: 'SCHEMA_INVALID',
      message: expect.stringMatching(/^Draft NOT saved\. Fix: 3\.31 otherAuthoritiesReported: is fact-only: it cannot be inferred\./),
      fieldErrors: [{ field: '3.31 otherAuthoritiesReported', problem: 'is fact-only: it cannot be inferred' }],
    });
    expect(store.has('report:NBOPS-1:v2')).toBe(false);
  });

  it('a saved intermediate draft is labelled per kind: Intermediate report v1 (stored id v2)', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, reportVersionIds: ['v1'], submissions: [initialSubmission] });
    store.set('report:NBOPS-1:v1', { versionId: 'v1', kind: 'initial' });
    const r = await saveReportDraft(inContext({ reportJson: intermediateExample, kind: 'intermediate' }), fnContext('acc-9'));
    expect(r).toMatchObject({
      ok: true,
      versionId: 'v2',
      versionLabel: 'Intermediate report v1',
      message: expect.stringMatching(/^Draft v2 saved \(Intermediate report v1\)\./),
    });
  });
});

describe('save-report-draft: quantity reuse (rehearsal)', () => {
  it('48,000 transfers as both 3.4 clients and 3.9 transactions from the same comment: not saved', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, reportVersionIds: ['v1'], submissions: [initialSubmission] });
    store.set('evidence:NBOPS-1', {
      ...evidence,
      items: evidence.items.map((i) => (i.id === 'E2' ? { ...i, excerpt: 'About 48,000 SEPA Instant transfers were rejected.' } : i)),
    });
    const d = JSON.parse(intermediateExample);
    d.clientsAffected = { value: 48000, evidenceIds: ['E2'], status: 'verified' };
    d.transactionsAffected = { value: 48000, evidenceIds: ['E2'], status: 'verified' };
    const r = await saveReportDraft(inContext({ reportJson: JSON.stringify(d), kind: 'intermediate' }), fnContext('acc-9'));
    expect(r).toMatchObject({ ok: false, errorCode: 'SCHEMA_INVALID', fieldErrors: [{ field: '3.4 clientsAffected' }] });
    expect((r as { fieldErrors: Array<{ fix: string }> }).fieldErrors[0].fix).toMatch(/^3\.4 counts clients, not transactions; the evidence only states transactions\./);
    expect(store.has('report:NBOPS-1:v2')).toBe(false);
  });
});
