/**
 * Review flow through the resolvers with Forge mocked: skeleton -> four-eyes
 * refusal -> approval (hash, chain, Jira comment) -> verify -> tamper.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
const definitions = new Map<string, (req: { payload?: unknown; context: unknown }) => Promise<unknown>>();
const posted: Array<{ path: string; body: unknown }> = [];
let commentStatus = 201;
/** EDIT_ISSUES of the caller, per accountId (Authorize API); default allowed. */
const cannotEdit = new Set<string>();
let currentCaller = '';
const interleave: Array<() => void> = [];

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (k: string) => structuredClone(store.get(k))),
    // returnValue 'PREVIOUS' returns the replaced value, as storage.updateCase expects.
    set: vi.fn(async (k: string, v: unknown, opts?: { returnValue?: string }) => {
      // Another writer landing between this write's read and its write.
      if (k === 'case:NBOPS-1') interleave.shift()?.();
      const previous = store.get(k);
      store.set(k, structuredClone(v));
      return opts?.returnValue === 'PREVIOUS' && previous !== undefined ? { key: k, value: structuredClone(previous) } : undefined;
    }),
    delete: vi.fn(async (k: string) => void store.delete(k)),
    transact: () => {
      const writes: Array<[string, unknown]> = [];
      const tx = {
        set: (k: string, v: unknown) => (writes.push([k, v]), tx),
        execute: async () => void writes.forEach(([k, v]) => store.set(k, structuredClone(v))),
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
  const names: Record<string, string> = { 'acc-drafter': 'Dana Drafter', 'acc-approver': 'Alex Approver' };
  const requestJira = async (r: { value: string }, init?: { method?: string; body?: string }) => {
    const [path, query = ''] = r.value.split('?');
    if (init?.method === 'POST') {
      posted.push({ path, body: JSON.parse(init.body ?? 'null') });
      return { ok: commentStatus < 300, status: commentStatus, json: async () => ({ id: '30001' }), text: async () => 'denied' };
    }
    if (path === '/rest/api/3/issue/NBOPS-1' && query === 'fields=project') {
      return { ok: true, status: 200, json: async () => ({ id: '10001', fields: { project: { key: 'NBOPS' } } }), text: async () => '' };
    }
    if (path === '/rest/api/3/user') {
      const id = new URLSearchParams(query).get('accountId') ?? '';
      const name = names[id];
      return { ok: !!name, status: name ? 200 : 404, json: async () => ({ displayName: name }), text: async () => '' };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' };
  };
  const route = (strings: TemplateStringsArray, ...values: unknown[]) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), ''),
  });
  const client = { requestJira, requestConfluence: requestJira };
  const authorize = () => ({
    onJiraIssue: (id: string) => ({ canEdit: async () => id === '10001' && !cannotEdit.has(currentCaller) }),
  });
  return { default: { asUser: () => client, asApp: () => client }, route, authorize };
});

const ctx = (accountId: string) => ({ accountId, extension: { issue: { key: 'NBOPS-1' } } });
const call = async <T>(name: string, accountId: string, payload?: unknown) => {
  currentCaller = accountId;
  return (await definitions.get(name)!({ payload, context: ctx(accountId) })) as T;
};

type Version = { versionId: string; status: string; hash?: string; prevHash: string | null; approvedBy?: string; approvedAt?: string; body: Record<string, { value: unknown }> };
type Res = { ok: boolean; error?: string; value?: Version; warning?: string; people?: Record<string, string> };

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
/** Classified 30 minutes ago: the initial deadline (classification + 4h) is still ahead. */
const caseAt = (awarenessMinAgo: number, classifiedMinAgo: number) => ({
  issueKey: 'NBOPS-1',
  entityIncidentCode: 'NB-NBOPS-1',
  entity: { name: 'NovaBank', lei: '', type: 'credit-institution', memberState: 'DE' },
  awarenessAt: minutesAgo(awarenessMinAgo),
  classifiedMajorAt: minutesAgo(classifiedMinAgo),
  classification: { criteria: ['critical-services'], decidedBy: 'acc-drafter', decidedAt: minutesAgo(classifiedMinAgo), rationale: 'r' },
});
const classifiedCase = caseAt(60, 30);
const evidence = {
  collectedAt: '2026-12-10T09:50:00.000Z',
  collectedBy: 'acc-drafter',
  warnings: [],
  items: [{ id: 'E1', source: 'jira-issue', ref: 'NBOPS-1', url: '/browse/NBOPS-1', title: 'NBOPS-1: Cards down', excerpt: 'Declines', capturedAt: 'x', contentHash: 'h' }],
};

beforeEach(async () => {
  store.clear();
  posted.length = 0;
  interleave.length = 0;
  cannotEdit.clear();
  commentStatus = 201;
  process.env.ENTITY_TIMEZONE = 'Europe/Berlin';
  store.set('case:NBOPS-1', classifiedCase);
  store.set('evidence:NBOPS-1', evidence);
  if (definitions.size === 0) await import('./index');
});

const skeleton = async () => (await call<Res>('generateSkeleton', 'acc-drafter')).value!;

describe('review flow', () => {
  it('the drafter cannot approve (four-eyes), another user can, and the hash is commented', async () => {
    const v1 = await skeleton();
    expect(v1.status).toBe('draft');
    // classified on 'Critical services affected' only: 2.6 is not applicable, not unknown
    expect((v1.body.geographicalSpread as unknown as { status: string }).status).toBe('not-applicable');

    const self = await call<Res>('approveReport', 'acc-drafter', { versionId: 'v1', acknowledgedUnknown: 4 });
    expect(self).toEqual({ ok: false, error: 'Four-eyes rule: the person who requested this draft cannot approve it.' });

    const noAck = await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 0 });
    expect(noAck.error).toMatch(/Acknowledge that 4 fields are unknown/);

    const ok = await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 });
    expect(ok.ok).toBe(true);
    expect(ok.warning).toBeUndefined();
    expect(ok.value).toMatchObject({ status: 'approved', approvedBy: 'acc-approver', prevHash: null });
    expect(ok.value!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(ok.people).toEqual({ 'acc-drafter': 'Dana Drafter', 'acc-approver': 'Alex Approver' });
    expect(store.get('report:NBOPS-1:v1')).toEqual(ok.value);

    expect(posted).toHaveLength(1);
    expect(posted[0].path).toBe('/rest/api/3/issue/NBOPS-1/comment');
    const text = JSON.stringify(posted[0].body);
    expect(text).toMatch(
      new RegExp(`DORA Initial notification v1 \\(version id v1\\) approved by Alex Approver at \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC \\(.*CET\\)\\. SHA-256: ${ok.value!.hash}`),
    );

    // Approved versions are immutable.
    const again = await call<Res>('requestReportChanges', 'acc-approver', { versionId: 'v1', reason: 'late' });
    expect(again).toEqual({ ok: false, error: 'Version v1 is approved and cannot be changed.' });
  });

  it('verify: intact, then tampered in KVS', async () => {
    await skeleton();
    await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 });
    const verified = await call<{ ok: boolean; value: { verified: boolean; mismatchedFields: string[] } }>('verifyReport', 'acc-x', { versionId: 'v1' });
    expect(verified.value).toMatchObject({ verified: true, mismatchedFields: [] });

    const stored = store.get('report:NBOPS-1:v1') as Version;
    stored.body.description.value = 'edited after approval';
    const tampered = await call<{ ok: boolean; value: { verified: boolean; mismatchedFields: string[] } }>('verifyReport', 'acc-x', { versionId: 'v1' });
    expect(tampered.value).toMatchObject({ verified: false, mismatchedFields: ['body.description'] });
  });

  it('request changes, redraft, approve: the second approval chains to the first', async () => {
    await skeleton();
    expect((await call<Res>('requestReportChanges', 'acc-approver', { versionId: 'v1', reason: '' })).error).toMatch(/reason/);
    const sent = await call<Res>('requestReportChanges', 'acc-approver', { versionId: 'v1', reason: 'Add Member States' });
    expect(sent.value!.status).toBe('changes-requested');

    const v2 = await skeleton();
    expect(v2.versionId).toBe('v2');
    const a2 = await call<Res>('approveReport', 'acc-approver', { versionId: 'v2', acknowledgedUnknown: 4 });
    expect(a2.value!.prevHash).toBeNull();

    const v3 = await skeleton();
    expect(v3.versionId).toBe('v3');
    // An older draft cannot be approved once a newer version exists.
    expect((await call<Res>('approveReport', 'acc-approver', { versionId: 'v2' })).error).toBe(
      'Only the latest version (v3) can be reviewed.',
    );
    const a3 = await call<Res>('approveReport', 'acc-approver', { versionId: 'v3', acknowledgedUnknown: 4 });
    expect(a3.value!.prevHash).toBe(a2.value!.hash);

    const panel = (await definitions.get('getPanelData')!({ context: ctx('acc-approver') })) as {
      approvedReport: { value: Version };
      timeZone: string;
      people: Record<string, string>;
    };
    expect(panel.approvedReport.value.versionId).toBe('v3');
    expect(panel.timeZone).toBe('Europe/Berlin');
    expect(panel.people['acc-approver']).toBe('Alex Approver');
  });

  it('a failed Jira comment does not undo the approval', async () => {
    await skeleton();
    commentStatus = 403;
    const r = await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 });
    expect(r.ok).toBe(true);
    expect(r.warning).toMatch(/comment could not be added/);
    expect((store.get('report:NBOPS-1:v1') as Version).status).toBe('approved');
  });

  it('unknown accountIds fall back to the id', async () => {
    await call<Res>('generateSkeleton', 'acc-nobody');
    const panel = (await definitions.get('getPanelData')!({ context: ctx('acc-x') })) as { people: Record<string, string> };
    expect(panel.people['acc-nobody']).toBeUndefined();
  });
});

describe('late submission', () => {
  beforeEach(() => {
    // Classified 5 hours ago: the initial deadline passed an hour ago.
    store.set('case:NBOPS-1', caseAt(320, 300));
  });

  it('approving after the initial deadline needs a reason of at least 20 characters', async () => {
    await skeleton();
    const none = await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 });
    expect(none.error).toMatch(/reason for late submission of at least 20 characters/);
    const short = await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4, lateReason: 'too short' });
    expect(short.ok).toBe(false);
  });

  it('stores the reason, includes it in the hash, and verifies', async () => {
    await skeleton();
    const reason = 'Classification data from the vendor arrived after the deadline.';
    const r = await call<Res & { value: { lateSubmissionReason?: string } }>('approveReport', 'acc-approver', {
      versionId: 'v1',
      acknowledgedUnknown: 4,
      lateReason: `  ${reason} `,
    });
    expect(r.ok).toBe(true);
    expect(r.value!.lateSubmissionReason).toBe(reason);

    const v = await call<{ ok: boolean; value: { verified: boolean; mismatchedFields: string[] } }>('verifyReport', 'acc-x', { versionId: 'v1' });
    expect(v.value.verified).toBe(true);
    const stored = store.get('report:NBOPS-1:v1') as { lateSubmissionReason: string };
    stored.lateSubmissionReason = 'changed afterwards';
    const t = await call<{ ok: boolean; value: { verified: boolean; mismatchedFields: string[] } }>('verifyReport', 'acc-x', { versionId: 'v1' });
    expect(t.value).toMatchObject({ verified: false, mismatchedFields: ['lateSubmissionReason'] });
  });

  it('a correction approved after an on-time submission is not a late submission', async () => {
    await skeleton();
    await call<Res>('approveReport', 'acc-approver', {
      versionId: 'v1',
      acknowledgedUnknown: 4,
      lateReason: 'Vendor data arrived after the deadline.',
    });
    await skeleton();
    const r = await call<Res & { value: { lateSubmissionReason?: string } }>('approveReport', 'acc-approver', {
      versionId: 'v2',
      acknowledgedUnknown: 4,
    });
    expect(r.ok).toBe(true);
    expect(r.value!.lateSubmissionReason).toBeUndefined();
  });
});

describe('classifyAsMajor with classifiedMajorAt', () => {
  it('rejects a time before awareness, stores a valid one', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, classification: undefined, classifiedMajorAt: undefined });
    const before = await call<Res>('classifyAsMajor', 'acc-drafter', {
      criteria: ['clients-transactions', 'geographical-spread', 'critical-services'],
      rationale: 'r',
      classifiedMajorAt: minutesAgo(90),
    });
    expect(before.error).toMatch(/before the awareness time/);
    const at = new Date(Date.parse(classifiedCase.awarenessAt) + 10 * 60_000).toISOString();
    const ok = await call<{ ok: boolean; value: { classifiedMajorAt: string }; people: Record<string, string> }>(
      'classifyAsMajor',
      'acc-drafter',
      { criteria: ['clients-transactions', 'geographical-spread', 'critical-services'], rationale: 'r', classifiedMajorAt: at },
    );
    expect(ok.value.classifiedMajorAt).toBe(at);
    expect(ok.people).toEqual({ 'acc-drafter': 'Dana Drafter' });
  });

  it('enforces Art. 8(1) of Delegated Regulation (EU) 2024/1772 in the backend, whatever the panel sent', async () => {
    store.set('case:NBOPS-1', { ...classifiedCase, classification: undefined, classifiedMajorAt: undefined });
    const res = await call<Res>('classifyAsMajor', 'acc-drafter', { criteria: ['economic-impact'], rationale: 'r' });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/^Not a major incident under Art\. 8\(1\)/);
    const ok = await call<{ ok: boolean; value: { classification: { dataLossesArt95b: boolean } } }>('classifyAsMajor', 'acc-drafter', {
      criteria: ['critical-services', 'data-losses'],
      dataLossesArt95b: true,
      rationale: 'r',
    });
    expect(ok.value.classification.dataLossesArt95b).toBe(true);
  });
});

describe('submission to the regulator', () => {
  type Sub = { versionId: string; versionHash: string; regulatorReference: string; submittedAt: string; submittedBy: string; submissionHash: string };
  type SubRes = { ok: boolean; error?: string; warning?: string; value?: { submissions?: Sub[]; reportVersionIds?: string[] }; people?: Record<string, string> };
  type VerifyRes = { ok: boolean; value: { verified: boolean; submission?: { verified: boolean; versionHashMatches: boolean } } };

  const approveV1 = async () => {
    await skeleton();
    return (await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 })).value!;
  };

  it('records the submission with its hash on the case, comments, and verify covers it', async () => {
    const v1 = await approveV1();
    posted.length = 0;
    const at = new Date().toISOString();
    const r = await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: ' BaFin-2026-0042 ', submittedAt: at });
    expect(r.ok).toBe(true);
    const sub = r.value!.submissions![0];
    expect(sub).toMatchObject({ versionId: 'v1', versionHash: v1.hash, regulatorReference: 'BaFin-2026-0042', submittedBy: 'acc-approver' });
    expect(sub.submissionHash).toMatch(/^[0-9a-f]{64}$/);
    expect((store.get('case:NBOPS-1') as { submissions: Sub[] }).submissions).toEqual([sub]);
    // The version itself is not rewritten.
    expect(store.get('report:NBOPS-1:v1')).toEqual(v1);

    expect(posted).toHaveLength(1);
    expect(JSON.stringify(posted[0].body)).toMatch(
      new RegExp(
        `DORA Initial notification v1 \\(version id v1\\) submitted to the regulator by Alex Approver at \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC \\(.*CET\\)\\. ` +
          `Reference: BaFin-2026-0042\\. Submission hash: ${sub.submissionHash}`,
      ),
    );

    const ok = await call<VerifyRes>('verifyReport', 'acc-x', { versionId: 'v1' });
    expect(ok.value).toMatchObject({ verified: true, submission: { verified: true } });
    const c = store.get('case:NBOPS-1') as { submissions: Sub[] };
    c.submissions[0].regulatorReference = 'BaFin-2026-9999';
    const bad = await call<VerifyRes>('verifyReport', 'acc-x', { versionId: 'v1' });
    expect(bad.value).toMatchObject({ verified: false, submission: { verified: false, versionHashMatches: true } });
  });

  it('refuses a second submission, a draft, a missing reference and a time before approval', async () => {
    const v1 = await approveV1();
    expect((await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: '', submittedAt: new Date().toISOString() })).error).toMatch(/reference is required/);
    expect((await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: '   ', submittedAt: new Date().toISOString() })).error).toMatch(/reference is required/);
    expect((await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', submittedAt: new Date().toISOString() })).error).toMatch(/reference is required/);
    const before = new Date(new Date(v1.approvedAt!).getTime() - 60_000).toISOString();
    expect((await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: 'R', submittedAt: before })).error).toMatch(/before the approval/);
    expect((await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: 'R', submittedAt: new Date().toISOString() })).ok).toBe(true);
    expect((await call<SubRes>('submitReport', 'acc-drafter', { versionId: 'v1', regulatorReference: 'R2', submittedAt: new Date().toISOString() })).error).toMatch(/already recorded/);
    await skeleton();
    expect((await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v2', regulatorReference: 'R', submittedAt: new Date().toISOString() })).error).toMatch(/not approved/);
  });

  it('a failed Jira comment does not undo the submission', async () => {
    await approveV1();
    commentStatus = 403;
    const r = await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: 'R', submittedAt: new Date().toISOString() });
    expect(r.ok).toBe(true);
    expect(r.warning).toMatch(/comment could not be added/);
  });
});

describe('concurrent case writes (optimistic writeId, one retry)', () => {
  type CaseRec = { writeId?: string; reportVersionIds?: string[]; submissions?: Array<{ versionId: string }> };
  const caseNow = () => store.get('case:NBOPS-1') as CaseRec;
  /** What a Rovo save-report-draft does to the case: claim the next version id. */
  const otherDraftLands = () => {
    const c = caseNow();
    store.set('case:NBOPS-1', { ...c, reportVersionIds: [...(c.reportVersionIds ?? []), 'v2'], writeId: 'other-1' });
  };

  it('a draft saved while the submission is written is kept, and the submission too', async () => {
    await skeleton();
    await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 });
    interleave.push(otherDraftLands);
    const r = await call<{ ok: boolean; error?: string }>('submitReport', 'acc-approver', {
      versionId: 'v1',
      regulatorReference: 'R',
      submittedAt: new Date().toISOString(),
    });
    expect(r.ok).toBe(true);
    expect(caseNow().reportVersionIds).toEqual(['v1', 'v2']);
    expect(caseNow().submissions?.map((x) => x.versionId)).toEqual(['v1']);
  });

  it('a second race in a row: the submission is refused and the other write is left in place', async () => {
    await skeleton();
    await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 });
    const original = structuredClone(caseNow());
    // A second writer working from the original copy lands during the retry.
    const stale = { ...original, reportVersionIds: ['v1', 'v3'], writeId: 'other-2' };
    interleave.push(otherDraftLands, () => store.set('case:NBOPS-1', structuredClone(stale)));
    posted.length = 0;
    const r = await call<{ ok: boolean; error?: string }>('submitReport', 'acc-approver', {
      versionId: 'v1',
      regulatorReference: 'R',
      submittedAt: new Date().toISOString(),
    });
    expect(r.error).toMatch(/changed by someone else at the same moment/);
    expect(caseNow()).toEqual(stale);
    expect(posted).toEqual([]);
  });

  it('two drafts racing get different version ids', async () => {
    await skeleton();
    interleave.push(otherDraftLands);
    const v = await skeleton();
    expect(v.versionId).toBe('v3');
    expect(caseNow().reportVersionIds).toEqual(['v1', 'v2', 'v3']);
  });
});

describe('Edit issue permission (Authorize API, EDIT_ISSUES)', () => {
  const FORBIDDEN = {
    ok: false,
    error: 'You need Edit issue permission to approve or submit regulatory reports.',
    errorCode: 'FORBIDDEN',
  };

  it('approve, request changes and mark as submitted are refused without it; nothing is written', async () => {
    await skeleton();
    cannotEdit.add('acc-viewer');
    expect(await call('approveReport', 'acc-viewer', { versionId: 'v1', acknowledgedUnknown: 4 })).toEqual(FORBIDDEN);
    expect(await call('requestReportChanges', 'acc-viewer', { versionId: 'v1', reason: 'Add Member States' })).toEqual(FORBIDDEN);
    expect((store.get('report:NBOPS-1:v1') as Version).status).toBe('draft');

    await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 });
    posted.length = 0;
    expect(
      await call('submitReport', 'acc-viewer', { versionId: 'v1', regulatorReference: 'R', submittedAt: new Date().toISOString() }),
    ).toEqual(FORBIDDEN);
    expect((store.get('case:NBOPS-1') as { submissions?: unknown[] }).submissions).toBeUndefined();
    expect(posted).toEqual([]);
  });

  it('a user with the permission is allowed (the four-eyes rule still applies to approval)', async () => {
    await skeleton();
    expect((await call<Res>('approveReport', 'acc-drafter', { versionId: 'v1', acknowledgedUnknown: 4 })).error).toMatch(/Four-eyes/);
    expect((await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 })).ok).toBe(true);
  });
});

describe('late reason at submission', () => {
  beforeEach(() => {
    // Classified 5 hours ago: the initial deadline passed an hour ago.
    store.set('case:NBOPS-1', caseAt(320, 300));
  });
  type SubRes = { ok: boolean; error?: string; value?: { submissions?: Array<{ lateSubmissionReason?: string; submissionHash: string }> } };

  it('an approval with a reason is reused; a submission without one needs its own', async () => {
    await skeleton();
    await call<Res>('approveReport', 'acc-approver', {
      versionId: 'v1',
      acknowledgedUnknown: 4,
      lateReason: 'Rollback took priority over reporting.',
    });
    const r = await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: 'R', submittedAt: new Date().toISOString() });
    expect(r.ok).toBe(true);
    expect(r.value!.submissions![0].lateSubmissionReason).toBeUndefined();
  });

  it('approved on time, submitted late: the reason is required and stored with the submission', async () => {
    // Approval before the deadline: write the approved version directly with an earlier approvedAt.
    store.set('case:NBOPS-1', caseAt(320, 300));
    await skeleton();
    const v1 = store.get('report:NBOPS-1:v1') as Record<string, unknown>;
    const { approveVersion } = await import('../domain/certificate');
    const approvedAt = new Date(Date.now() - 290 * 60_000).toISOString(); // 10 min after classification
    store.set('report:NBOPS-1:v1', approveVersion(v1 as never, 'acc-approver', approvedAt, null));

    const none = await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: 'R', submittedAt: new Date().toISOString() });
    expect(none.error).toMatch(/reason for late submission of at least 20 characters/);
    const ok = await call<SubRes>('submitReport', 'acc-approver', {
      versionId: 'v1',
      regulatorReference: 'R',
      submittedAt: new Date().toISOString(),
      lateReason: ' Regulator portal was unavailable for an hour. ',
    });
    expect(ok.ok).toBe(true);
    expect(ok.value!.submissions![0].lateSubmissionReason).toBe('Regulator portal was unavailable for an hour.');
    const verified = await call<{ value: { verified: boolean } }>('verifyReport', 'acc-x', { versionId: 'v1' });
    expect(verified.value.verified).toBe(true);
  });
});

describe('intermediate report flow', () => {
  type SubRes = { ok: boolean; error?: string; value?: { submissions?: Array<Record<string, unknown>> } };
  type V = Version & { kind: string };

  it('initial submitted -> intermediate skeleton (3.1 from the submission) -> approved in the same chain -> submitted', async () => {
    const initial = (await skeleton()) as V;
    expect(initial.kind).toBe('initial');
    const v1 = (await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 })).value!;

    // Before the initial submission a new draft is still an initial notification.
    expect(((await call<Res>('getReport', 'acc-x')).value as V).kind).toBe('initial');
    const submitted = await call<SubRes>('submitReport', 'acc-approver', {
      versionId: 'v1',
      regulatorReference: 'BaFin-2026-0042',
      submittedAt: new Date().toISOString(),
    });
    expect(submitted.value!.submissions![0]).toMatchObject({ versionId: 'v1', kind: 'initial' });

    const v2 = (await skeleton()) as V;
    expect(v2).toMatchObject({ versionId: 'v2', kind: 'intermediate', status: 'draft' });
    expect(v2.body.competentAuthorityReference).toMatchObject({
      value: 'BaFin-2026-0042',
      status: 'verified',
      evidenceIds: ['submission:v1'],
    });
    expect(v2.body.duration.value).toBeNull();
    // Classified on critical services only: 3.18, 3.19, 3.20 are not applicable and not acknowledged as unknown.
    expect([v2.body.memberStateImpactTypes, v2.body.memberStateImpactDescription, v2.body.dataLosses].map((f) => (f as { status?: string }).status)).toEqual([
      'not-applicable',
      'not-applicable',
      'not-applicable',
    ]);
    expect((await call<Res>('approveReport', 'acc-approver', { versionId: 'v2', acknowledgedUnknown: 16 })).error).toMatch(/13/);

    posted.length = 0;
    expect((await call<Res>('approveReport', 'acc-drafter', { versionId: 'v2', acknowledgedUnknown: 13 })).error).toMatch(/Four-eyes/);
    const a2 = await call<Res>('approveReport', 'acc-approver', { versionId: 'v2', acknowledgedUnknown: 13 });
    expect(a2.ok).toBe(true);
    // One chain per case: the intermediate report links to the approved initial notification.
    expect(a2.value!.prevHash).toBe(v1.hash);
    expect(JSON.stringify(posted[0].body)).toMatch(/DORA Intermediate report v1 \(version id v2\) approved by Alex Approver/);

    const verified = await call<{ ok: boolean; value: { verified: boolean; prevHashMatches: boolean } }>('verifyReport', 'acc-x', {
      versionId: 'v2',
    });
    expect(verified.value).toMatchObject({ verified: true, prevHashMatches: true });

    posted.length = 0;
    const s2 = await call<SubRes>('submitReport', 'acc-approver', {
      versionId: 'v2',
      regulatorReference: 'BaFin-2026-0042',
      submittedAt: new Date().toISOString(),
    });
    expect(s2.ok).toBe(true);
    expect(s2.value!.submissions!.map((s) => [s.versionId, s.kind])).toEqual([
      ['v1', 'initial'],
      ['v2', 'intermediate'],
    ]);
    expect(JSON.stringify(posted[0].body)).toMatch(/DORA Intermediate report v1 \(version id v2\) submitted to the regulator by Alex Approver/);

    const v2verify = await call<{ ok: boolean; value: { verified: boolean; submission: { verified: boolean } } }>('verifyReport', 'acc-x', {
      versionId: 'v2',
    });
    expect(v2verify.value).toMatchObject({ verified: true, submission: { verified: true } });
  });

  it('"newest approved" is checked per report kind', async () => {
    await skeleton();
    await call<Res>('approveReport', 'acc-approver', { versionId: 'v1', acknowledgedUnknown: 4 });
    await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: 'R-1', submittedAt: new Date().toISOString() });
    await skeleton();
    await call<Res>('approveReport', 'acc-approver', { versionId: 'v2', acknowledgedUnknown: 13 });
    // v1 (initial) is already submitted; v2 is the newest approved intermediate report.
    expect(
      (await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v1', regulatorReference: 'R-1', submittedAt: new Date().toISOString() }))
        .error,
    ).toMatch(/already recorded/);
    expect(
      (await call<SubRes>('submitReport', 'acc-approver', { versionId: 'v2', regulatorReference: 'R-1', submittedAt: new Date().toISOString() }))
        .ok,
    ).toBe(true);
  });
});
