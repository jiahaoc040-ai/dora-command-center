import { describe, expect, it } from 'vitest';
import {
  approvedChain,
  chainSummary,
  defaultComparePair,
  diffReports,
  historyStatus,
  isLongChange,
  preview,
  sameValue,
  shortHash,
} from './diff';
import type { InitialNotification, ReportVersion } from './reportFields';

const unknown = { value: null, evidenceIds: [], status: 'unknown' as const };
const base = (): InitialNotification => ({
  kind: 'initial',
  incidentReferenceCode: { value: 'NB-NBOPS-1', evidenceIds: [], status: 'verified' },
  detectedAt: { value: '2026-12-10T09:15:00.000Z', evidenceIds: [], status: 'verified' },
  classifiedMajorAt: { value: '2026-12-10T09:40:00.000Z', evidenceIds: [], status: 'verified' },
  description: { value: 'SEPA Instant Payments unavailable', evidenceIds: ['E1'], status: 'verified' },
  classificationCriteria: { value: ['critical-services'], evidenceIds: [], status: 'verified' },
  geographicalSpread: { value: ['DE', 'FR'], evidenceIds: ['E1'], status: 'inferred', note: 'From the description' },
  discovery: unknown,
  originatesFromThirdParty: { value: false, evidenceIds: ['E3'], status: 'inferred', note: 'No vendor named' },
  bcpActivated: unknown,
  otherInformation: unknown,
  missingInformation: ['How the incident was discovered'],
});

describe('diffReports', () => {
  it('no changes between equal bodies', () => {
    expect(diffReports(base(), base())).toEqual([]);
  });

  it('reports value, status and evidence changes, only for changed fields, in Annex I order', () => {
    const to = base();
    to.originatesFromThirdParty = { value: false, evidenceIds: ['E3', 'E7'], status: 'verified' };
    to.geographicalSpread = { value: ['DE', 'FR', 'NL', 'ES', 'IT'], evidenceIds: ['E2'], status: 'inferred', note: 'x' };
    to.discovery = { value: 'Monitoring alert', evidenceIds: ['E4'], status: 'verified' };
    const d = diffReports(base(), to)!;
    expect(d.map((c) => c.annex)).toEqual(['2.6', '2.7', '2.8']);
    expect(d[0]).toEqual({
      key: 'geographicalSpread',
      annex: '2.6',
      label: 'Materiality thresholds for the classification criterion ‘Geographical spread’',
      value: { from: ['DE', 'FR'], to: ['DE', 'FR', 'NL', 'ES', 'IT'] },
      evidenceAdded: ['E2'],
      evidenceRemoved: ['E1'],
    });
    expect(d[1]).toMatchObject({ value: { from: null, to: 'Monitoring alert' }, status: { from: 'unknown', to: 'verified' }, evidenceAdded: ['E4'] });
    // inferred -> verified with the same value: status and evidence only.
    expect(d[2]).toEqual({
      key: 'originatesFromThirdParty',
      annex: '2.8',
      label: 'Indication whether the major ICT-related incident originates from a third-party provider or another financial entity',
      status: { from: 'inferred', to: 'verified' },
      evidenceAdded: ['E7'],
      evidenceRemoved: [],
    });
  });

  it('ignores notes, missingInformation and evidence order', () => {
    const to = base();
    to.geographicalSpread = { ...to.geographicalSpread, note: 'Another note' };
    to.missingInformation = [];
    const from = base();
    from.description = { ...from.description, evidenceIds: ['E1', 'E2'] };
    to.description = { ...to.description, evidenceIds: ['E2', 'E1'] };
    expect(diffReports(from, to)).toEqual([]);
  });

  it('a changed 2.7 "other" description is a value change', () => {
    const from = base();
    from.discovery = { value: 'other', otherSpecification: 'Press', evidenceIds: ['E4'], status: 'verified' };
    const to = structuredClone(from);
    to.discovery.otherSpecification = 'A client on social media';
    expect(diffReports(from, to)![0]).toMatchObject({
      key: 'discovery',
      value: { from: 'other: Press', to: 'other: A client on social media' },
    });
  });

  it('array order is a value change', () => {
    const to = base();
    to.geographicalSpread = { ...to.geographicalSpread, value: ['FR', 'DE'] };
    expect(diffReports(base(), to)!.map((c) => c.key)).toEqual(['geographicalSpread']);
  });

  it('sameValue ignores object key order', () => {
    expect(sameValue({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 })).toBe(true);
    expect(sameValue(null, undefined)).toBe(true);
    expect(sameValue(false, null)).toBe(false);
  });
});

describe('defaultComparePair', () => {
  const v = (versionId: string, kind: 'initial' | 'intermediate' = 'initial') => ({ versionId, kind });
  it('previous vs latest', () => {
    expect(defaultComparePair([v('v1'), v('v2'), v('v3')])).toEqual({ from: 'v2', to: 'v3' });
    expect(defaultComparePair([v('v1')])).toEqual({ from: 'v1', to: 'v1' });
    expect(defaultComparePair([])).toBeNull();
  });

  it('the previous version of the same kind', () => {
    expect(defaultComparePair([v('v1'), v('v2'), v('v3', 'intermediate')])).toEqual({ from: 'v3', to: 'v3' });
    expect(defaultComparePair([v('v1'), v('v2', 'intermediate'), v('v3'), v('v4', 'intermediate')])).toEqual({ from: 'v2', to: 'v4' });
  });
});

describe('diffReports across kinds', () => {
  it('is null for an initial notification and an intermediate report', () => {
    const intermediate = { kind: 'intermediate', missingInformation: [] } as unknown as Parameters<typeof diffReports>[1];
    expect(diffReports(base(), intermediate)).toBeNull();
  });
});

const h = (c: string) => c.repeat(64);
const version = (versionId: string, over: Partial<ReportVersion>): ReportVersion => ({
  versionId,
  kind: 'initial',
  body: base(),
  status: 'draft',
  draftedBy: 'rovo-agent',
  createdAt: '2026-12-10T10:00:00.000Z',
  prevHash: null,
  ...over,
});

describe('approvedChain', () => {
  const v1 = version('v1', { status: 'changes-requested' });
  const v3 = version('v3', { status: 'approved', hash: h('a'), prevHash: null });
  const v4 = version('v4', { status: 'draft' });
  const v5 = version('v5', { status: 'approved', hash: h('b'), prevHash: h('a') });

  it('links approved versions in order and skips the others', () => {
    const chain = approvedChain([v1, v3, v4, v5]);
    expect(chain.broken).toBe(false);
    expect(chain.links.map((l) => l.versionId)).toEqual(['v3', 'v5']);
    expect(chainSummary(chain)).toBe('Approved chain: v3 (aaaaaaaaaaaa) → v5 (bbbbbbbbbbbb)');
  });

  it('a prevHash that does not match the previous approved hash breaks the chain', () => {
    const tampered = { ...v5, prevHash: h('c') };
    const chain = approvedChain([v3, tampered]);
    expect(chain.broken).toBe(true);
    expect(chain.links.map((l) => l.linked)).toEqual([true, false]);
    expect(chainSummary(chain)).toBe('Approved chain: v3 (aaaaaaaaaaaa) → v5 (bbbbbbbbbbbb) ✗ — chain broken');
  });

  it('the first approved version must have prevHash null, and a hash', () => {
    expect(approvedChain([{ ...v3, prevHash: h('f') }]).broken).toBe(true);
    expect(approvedChain([{ ...v3, hash: undefined }]).broken).toBe(true);
  });

  it('no approved version', () => {
    expect(approvedChain([v1, v4])).toEqual({ links: [], broken: false });
    expect(chainSummary(approvedChain([]))).toBe('Approved chain: no approved version yet');
  });

  it('shortHash is 12 characters', () => {
    expect(shortHash('ca320e75fb4a0011223344')).toBe('ca320e75fb4a');
    expect(shortHash(null)).toBe('—');
  });
});

describe('long values', () => {
  it('a change is long when either side is over 200 characters', () => {
    expect(isLongChange('a'.repeat(200), 'b')).toBe(false);
    expect(isLongChange('a'.repeat(201), 'b')).toBe(true);
    expect(isLongChange('b', 'a'.repeat(201))).toBe(true);
    // characters, not UTF-16 units
    expect(isLongChange('事'.repeat(200), '')).toBe(false);
  });

  it('preview keeps the first 160 characters and adds …', () => {
    expect(preview('x'.repeat(160))).toEqual({ text: 'x'.repeat(160), truncated: false });
    expect(preview('x'.repeat(161))).toEqual({ text: `${'x'.repeat(160)}…`, truncated: true });
    expect(preview('😀'.repeat(170)).text).toBe(`${'😀'.repeat(160)}…`);
  });
});

describe('historyStatus', () => {
  const draft = version('v1', { status: 'draft' });
  it('a draft followed by a newer version is superseded; the latest draft stays a draft', () => {
    expect(historyStatus(draft, 'v2')).toBe('superseded');
    expect(historyStatus(draft, 'v1')).toBe('draft');
  });
  it('other statuses are unchanged; a submitted approved version shows submitted', () => {
    expect(historyStatus(version('v1', { status: 'changes-requested' }), 'v2')).toBe('changes-requested');
    expect(historyStatus(version('v1', { status: 'approved' }), 'v2')).toBe('approved');
    expect(historyStatus(version('v1', { status: 'approved' }), 'v2', true)).toBe('submitted');
  });
});

describe('chain summary with submissions', () => {
  it('adds → submitted (ref …) after a submitted version', () => {
    const v3 = version('v3', { status: 'approved', hash: h('a'), prevHash: null });
    const v5 = version('v5', { status: 'approved', hash: h('b'), prevHash: h('a') });
    const chain = approvedChain([v3, v5]);
    expect(chainSummary(chain, [{ versionId: 'v5', regulatorReference: 'BaFin-2026-0042' }])).toBe(
      'Approved chain: v3 (aaaaaaaaaaaa) → v5 (bbbbbbbbbbbb) → submitted (ref BaFin-2026-0042)',
    );
    expect(chainSummary(approvedChain([v3]), [{ versionId: 'v3', regulatorReference: 'R1' }])).toBe(
      'Approved chain: v3 (aaaaaaaaaaaa) → submitted (ref R1)',
    );
  });
});

describe('chainSummary labels', () => {
  it('uses the per-kind label when given', () => {
    const chain = { links: [{ versionId: 'v3', hash: 'a'.repeat(64), linked: true }], broken: false };
    expect(chainSummary(chain as never, [], (id) => (id === 'v3' ? 'Intermediate report v1' : id))).toMatch(/^Approved chain: Intermediate report v1 \(/);
  });
});
