/**
 * MCP tools with @forge/api and @forge/kvs mocked: response formats,
 * authorization (BROWSE_PROJECTS), unknown issues, and that nothing is written.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCaseStatus, getMissingFields, getReportCertificate } from './tools';
import { approveVersion, createSubmission } from '../domain/certificate';
import { generateSkeleton, newReportVersion, reportKey } from '../domain/report';
import { generateIntermediateSkeleton } from '../domain/intermediateReport';
import type { RegulatoryCase } from '../domain/regulatoryCase';
import type { ReportVersion } from '../domain/reportFields';

const store = new Map<string, unknown>();
const writes: string[] = [];
let browsable = new Set<string>();
/** authorize() throws, as it does without an invoking user. */
let authorizeThrows = false;

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (k: string) => store.get(k)),
    set: vi.fn(async (k: string) => void writes.push(k)),
    delete: vi.fn(async (k: string) => void writes.push(k)),
  },
}));

const issueIds: Record<string, string> = { 'NBOPS-1': '10001', 'SECRET-1': '20002', 'EMPTY-1': '30003' };
vi.mock('@forge/api', () => {
  const route = (strings: TemplateStringsArray, ...values: unknown[]) => ({
    value: strings.reduce((acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), ''),
  });
  const requestJira = async (r: { value: string }) => {
    const key = /\/issue\/([^?]+)/.exec(r.value)?.[1] ?? '';
    const id = issueIds[key];
    return { ok: Boolean(id), status: id ? 200 : 404, json: async () => ({ id, key }) };
  };
  return {
    default: { asApp: () => ({ requestJira }), asUser: () => ({ requestJira }) },
    route,
    authorize: () => {
      if (authorizeThrows) throw new Error('Couldn’t find the accountId of the invoking user.');
      return {
        onJira: async (checks: Array<{ issues: string[] }>) => [
          { permission: 'BROWSE_PROJECTS', issues: checks[0].issues.filter((i) => browsable.has(i)).map(Number) },
        ],
      };
    },
  };
});

const entity = { name: 'NovaBank', lei: '', type: 'credit-institution', memberState: 'DE' };
const evidence = [{ id: 'E1', source: 'jira-issue', title: 'NBOPS-1: Card payments down', excerpt: 'Declines.' }];

/**
 * NBOPS-1: initial v1 approved and submitted, intermediate v2 approved (chained to v1),
 * v3 an intermediate draft. Classified on Saturday 2026-12-12: the initial limit falls on
 * Saturday, not extended for a credit institution (Art. 5(5)).
 */
function seed() {
  const base: RegulatoryCase = {
    issueKey: 'NBOPS-1',
    entityIncidentCode: 'NB-NBOPS-1',
    entity,
    awarenessAt: '2026-12-12T07:00:00.000Z',
    openedBy: 'acc-ic',
    openedAt: '2026-12-12T07:05:00.000Z',
    classifiedMajorAt: '2026-12-12T08:00:00.000Z',
    classification: { criteria: ['critical-services'], rationale: 'Card payments down', decidedBy: 'acc-ic', decidedAt: '2026-12-12T08:00:00.000Z' },
  } as unknown as RegulatoryCase;
  const v1 = approveVersion(
    newReportVersion('v1', generateSkeleton(base, evidence), 'skeleton-generator', '2026-12-12T09:00:00.000Z', { createdBy: 'acc-drafter' }),
    'acc-approver',
    '2026-12-12T10:00:00.000Z',
    null,
  );
  const s1 = createSubmission({
    versionId: 'v1',
    versionHash: v1.hash!,
    regulatorReference: 'BAFIN-2026-0042',
    submittedAt: '2026-12-12T10:30:00.000Z',
    submittedBy: 'acc-approver',
    kind: 'initial',
  });
  const v2 = approveVersion(
    newReportVersion('v2', generateIntermediateSkeleton(s1, ['critical-services']), 'skeleton-generator', '2026-12-13T09:00:00.000Z', {
      createdBy: 'acc-drafter',
    }),
    'acc-approver',
    '2026-12-13T10:00:00.000Z',
    v1.hash!,
  );
  const v3 = newReportVersion('v3', generateIntermediateSkeleton(s1, ['critical-services']), 'rovo-agent', '2026-12-13T11:00:00.000Z', {
    requestedBy: 'acc-drafter',
  });
  const c = { ...base, reportVersionIds: ['v1', 'v2', 'v3'], submissions: [s1] };
  store.set('case:NBOPS-1', c);
  for (const v of [v1, v2, v3]) store.set(reportKey('NBOPS-1', v.versionId), v);
  store.set('case:SECRET-1', { ...c, issueKey: 'SECRET-1' });
  return { v1, v2, v3, s1 };
}

const SNAPSHOT_KEYS = () => [...store.keys()].sort();

beforeEach(() => {
  store.clear();
  writes.length = 0;
  browsable = new Set(['10001', '30003']);
  authorizeThrows = false;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('get-case-status', () => {
  it('state, criteria, deadlines with adjustments, stage and the latest version of each report', async () => {
    seed();
    const r = await getCaseStatus({ issueKey: 'NBOPS-1' });
    expect(r).toEqual({
      ok: true,
      issueKey: 'NBOPS-1',
      state: 'classified',
      entityIncidentCode: 'NB-NBOPS-1',
      entity,
      awarenessAt: '2026-12-12T07:00:00.000Z',
      classifiedMajorAt: '2026-12-12T08:00:00.000Z',
      classificationCriteria: [{ id: 'critical-services', label: 'Critical services affected' }],
      deadlines: {
        initial: '2026-12-12T12:00:00.000Z',
        initialBoundBy: 'classification+4h',
        initialBoundText: 'Bound by classification + 4 hours (Art. 5(1)(a))',
        intermediate: '2026-12-15T10:30:00.000Z',
        intermediateBasis: 'submitted',
        final: '2027-01-15T10:30:00.000Z',
        finalBasis: 'projected',
        adjustments: {
          initial: {
            original: '2026-12-12T12:00:00.000Z',
            reason: 'Saturday',
            extendedTo: null,
            article: 'Art. 5(5)',
            exclusion: 'credit institution',
            text: '2026-12-12 (Saturday): not extended, Art. 5(5) (credit institution)',
          },
        },
      },
      stage: 'intermediate',
      reports: {
        initial: {
          latest: {
            versionId: 'v1',
            label: 'Initial notification v1',
            status: 'approved',
            createdAt: '2026-12-12T09:00:00.000Z',
            approvedAt: '2026-12-12T10:00:00.000Z',
          },
          latestApproved: { versionId: 'v1', label: 'Initial notification v1', approvedAt: '2026-12-12T10:00:00.000Z' },
          submitted: { versionId: 'v1', regulatorReference: 'BAFIN-2026-0042', submittedAt: '2026-12-12T10:30:00.000Z' },
        },
        intermediate: {
          latest: { versionId: 'v3', label: 'Intermediate report v2', status: 'draft', createdAt: '2026-12-13T11:00:00.000Z' },
          latestApproved: { versionId: 'v2', label: 'Intermediate report v1', approvedAt: '2026-12-13T10:00:00.000Z' },
          submitted: null,
        },
      },
    });
  });

  it('an open case has no deadlines yet', async () => {
    store.set('case:EMPTY-1', {
      issueKey: 'EMPTY-1',
      entityIncidentCode: 'NB-EMPTY-1',
      entity,
      awarenessAt: '2026-12-12T07:00:00.000Z',
      openedBy: 'acc-ic',
      openedAt: '2026-12-12T07:05:00.000Z',
    });
    expect(await getCaseStatus({ issueKey: 'EMPTY-1' })).toMatchObject({
      ok: true,
      state: 'open',
      classificationCriteria: [],
      deadlines: null,
      stage: 'initial',
      reports: { initial: { latest: null, latestApproved: null, submitted: null } },
    });
  });
});

describe('get-missing-fields', () => {
  it('unknown fields of the newest version, whom to ask, fact-only', async () => {
    seed();
    const r = await getMissingFields({ issueKey: 'NBOPS-1' });
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({ ok: true, issueKey: 'NBOPS-1', versionId: 'v3', label: 'Intermediate report v2', kind: 'intermediate', status: 'draft' });
    expect(r.missingFields.find((f) => f.annex === '3.4')).toEqual({
      field: '3.4 clientsAffected',
      annex: '3.4',
      label: 'Number of clients affected',
      factOnly: true,
      askWhom: 'Business Analyst',
      missingInformation: ['Number of clients affected (Annex I 3.4): not supported by collected evidence'],
    });
    expect(r.missingFields.find((f) => f.annex === '3.2')).toMatchObject({ factOnly: false, askWhom: 'the service owner' });
    // backend-set (3.1) and not-applicable (3.18-3.20: criteria not met) fields are not missing
    expect(r.missingFields.map((f) => f.annex)).not.toEqual(expect.arrayContaining(['3.1']));
    expect(r.missingFields.some((f) => ['3.18', '3.19', '3.20'].includes(f.annex))).toBe(false);
  });

  it('NO_REPORT before any draft', async () => {
    store.set('case:EMPTY-1', { issueKey: 'EMPTY-1', entityIncidentCode: 'X', entity, awarenessAt: '2026-12-12T07:00:00.000Z' });
    expect(await getMissingFields({ issueKey: 'EMPTY-1' })).toMatchObject({ ok: false, errorCode: 'NO_REPORT' });
  });
});

describe('get-report-certificate', () => {
  it('approved versions with hash, prevHash, submission and a verification recomputed now', async () => {
    const { v1, v2, s1 } = seed();
    const r = await getReportCertificate({ issueKey: 'NBOPS-1' });
    if (!r.ok) throw new Error(r.message);
    expect(r.kind).toBeNull();
    expect(r.certificates.map((c) => c.versionId)).toEqual(['v1', 'v2']);
    expect(r.certificates[0]).toEqual({
      versionId: 'v1',
      label: 'Initial notification v1',
      kind: 'initial',
      approvedBy: 'acc-approver',
      approvedAt: '2026-12-12T10:00:00.000Z',
      hash: v1.hash,
      prevHash: null,
      submission: {
        regulatorReference: 'BAFIN-2026-0042',
        submittedAt: '2026-12-12T10:30:00.000Z',
        submittedBy: 'acc-approver',
        submissionHash: s1.submissionHash,
      },
      verification: {
        verified: true,
        storedHash: v1.hash,
        computedHash: v1.hash,
        mismatchedFields: [],
        prevHashMatches: true,
        submission: { verified: true, storedHash: s1.submissionHash, computedHash: s1.submissionHash, versionHashMatches: true },
      },
    });
    expect(r.certificates[1]).toMatchObject({ prevHash: v1.hash, submission: null, verification: { verified: true, prevHashMatches: true } });
    expect(v2.prevHash).toBe(v1.hash);
  });

  it('kind filters, and the chain is still checked across kinds', async () => {
    seed();
    const r = await getReportCertificate({ issueKey: 'NBOPS-1', kind: 'intermediate' });
    if (!r.ok) throw new Error(r.message);
    expect(r.certificates.map((c) => c.versionId)).toEqual(['v2']);
    expect(r.certificates[0].verification).toMatchObject({ verified: true, prevHashMatches: true });
    expect(await getReportCertificate({ issueKey: 'NBOPS-1', kind: 'final' })).toMatchObject({ ok: false, errorCode: 'INVALID_INPUT' });
  });

  it('a version changed in KVS after approval fails verification and names the part', async () => {
    const { v1 } = seed();
    const tampered: ReportVersion = { ...v1, body: { ...v1.body, otherInformation: { value: 'edited', evidenceIds: ['E1'], status: 'verified' } } } as ReportVersion;
    store.set(reportKey('NBOPS-1', 'v1'), tampered);
    const r = await getReportCertificate({ issueKey: 'NBOPS-1', kind: 'initial' });
    if (!r.ok) throw new Error(r.message);
    expect(r.certificates[0].verification).toMatchObject({ verified: false, mismatchedFields: ['body.otherInformation'] });
  });
});

describe('authorization and unknown issues (all three tools)', () => {
  const tools = { getCaseStatus, getMissingFields, getReportCertificate };

  for (const [name, tool] of Object.entries(tools)) {
    it(`${name}: no browse permission -> FORBIDDEN, nothing of the case in the answer`, async () => {
      seed();
      const r = await tool({ issueKey: 'SECRET-1' });
      expect(r).toEqual({ ok: false, errorCode: 'FORBIDDEN', message: 'You do not have access to SECRET-1, or it does not exist.' });
    });

    it(`${name}: an issue that does not exist gets the same FORBIDDEN answer`, async () => {
      seed();
      expect(await tool({ issueKey: 'NOPE-9' })).toEqual({
        ok: false,
        errorCode: 'FORBIDDEN',
        message: 'You do not have access to NOPE-9, or it does not exist.',
      });
    });

    it(`${name}: the issue in context is checked too; a failing permission check denies`, async () => {
      seed();
      expect(await tool({ context: { jira: { issueKey: 'SECRET-1' } } })).toMatchObject({ errorCode: 'FORBIDDEN' });
      authorizeThrows = true;
      expect(await tool({ issueKey: 'NBOPS-1' })).toMatchObject({ errorCode: 'FORBIDDEN' });
    });

    it(`${name}: no issue, or not an issue key`, async () => {
      expect(await tool({})).toMatchObject({ ok: false, errorCode: 'NO_ISSUE' });
      expect(await tool({ issueKey: '../case' })).toMatchObject({ ok: false, errorCode: 'NO_ISSUE' });
    });

    it(`${name}: an issue without a case`, async () => {
      expect(await tool({ issueKey: 'EMPTY-1' })).toMatchObject({ ok: false, errorCode: 'CASE_NOT_OPEN' });
    });

    it(`${name}: reads only, never writes`, async () => {
      seed();
      const before = SNAPSHOT_KEYS();
      await tool({ issueKey: 'NBOPS-1' });
      expect(writes).toEqual([]);
      expect(SNAPSHOT_KEYS()).toEqual(before);
    });
  }
});

describe('whom to ask', () => {
  it('ASK_WHOM is the whom-to-ask table of the agent prompt', async () => {
    const { readFileSync } = await import('node:fs');
    const { ASK_WHOM, ASK_WHOM_DEFAULT } = await import('../domain/reportFields');
    const prompt = readFileSync(new URL('../../rovo/prompts/dora-reporting-officer.txt', import.meta.url), 'utf8');
    const table: Record<string, string> = {};
    let fallback = '';
    for (const m of prompt.matchAll(/^ {7}(.+?) \.{3,} (.+)$/gm)) {
      const numbers = m[1].match(/^\d\.\d+(?:, \d\.\d+)*/)?.[0];
      if (numbers) for (const n of numbers.split(', ')) table[n] = m[2].trim();
      else if (m[1].startsWith('any other field')) fallback = m[2].trim();
    }
    expect(table).toEqual(ASK_WHOM);
    expect(fallback).toBe(ASK_WHOM_DEFAULT);
  });
});
