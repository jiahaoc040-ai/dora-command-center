import { describe, expect, it } from 'vitest';
import {
  approveVersion,
  canonicalJson,
  certificateHash,
  createSubmission,
  sha256Hex,
  submissionHash,
  verifySubmission,
  verifyVersion,
  type CertificateInput,
} from './certificate';
import type { SubmissionContent } from './submission';
import type { InitialNotification, IntermediateReport, ReportVersion } from './reportFields';
import { approvedChain } from './diff';
import { generateIntermediateSkeleton } from './intermediateReport';

const unknown = { value: null, evidenceIds: [], status: 'unknown' as const };
const body: InitialNotification = {
  kind: 'initial',
  incidentReferenceCode: { value: 'NB-NBOPS-1', evidenceIds: [], status: 'verified', note: 'Set from the regulatory case record' },
  detectedAt: { value: '2026-12-10T09:12:00.000Z', evidenceIds: [], status: 'verified' },
  classifiedMajorAt: { value: '2026-12-10T09:40:00.000Z', evidenceIds: [], status: 'verified' },
  description: { value: 'Card authorisation down', evidenceIds: ['E1'], status: 'verified' },
  classificationCriteria: { value: ['critical-services'], evidenceIds: [], status: 'verified' },
  geographicalSpread: unknown,
  discovery: unknown,
  originatesFromThirdParty: { value: false, evidenceIds: ['E2'], status: 'inferred', note: 'No vendor named' },
  bcpActivated: unknown,
  otherInformation: unknown,
  missingInformation: ['Member States affected'],
};
const input = (): CertificateInput & { body: InitialNotification } => ({
  body: structuredClone(body),
  approvedBy: 'acc-approver',
  approvedAt: '2026-12-10T11:00:00.000Z',
  prevHash: null,
});

describe('canonicalJson', () => {
  it('sorts keys recursively and drops whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 'x' } })).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
  });

  it('keeps array order', () => {
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });

  it('follows JSON.stringify for undefined, null and strings', () => {
    expect(canonicalJson({ a: undefined, b: null, c: 'é"\n' })).toBe('{"b":null,"c":"é\\"\\n"}');
    expect(canonicalJson([undefined])).toBe('[null]');
  });

  it('rejects values JSON cannot represent faithfully', () => {
    expect(() => canonicalJson({ n: Number.NaN })).toThrow(TypeError);
    expect(() => canonicalJson({ n: BigInt(1) })).toThrow(TypeError);
  });
});

describe('certificateHash', () => {
  it('is SHA-256 hex', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(certificateHash(input())).toMatch(/^[0-9a-f]{64}$/);
  });

  it('same content in a different key order gives the same hash', () => {
    const a = input();
    const reordered = JSON.parse(
      JSON.stringify({
        prevHash: a.prevHash,
        approvedAt: a.approvedAt,
        body: Object.fromEntries(Object.entries(a.body).reverse()),
        approvedBy: a.approvedBy,
      }),
    ) as CertificateInput;
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(a));
    expect(certificateHash(reordered)).toBe(certificateHash(a));
  });

  it('changing one field changes the hash', () => {
    const base = certificateHash(input());
    const edited = input();
    edited.body.description.value = 'Card authorisation down.';
    expect(certificateHash(edited)).not.toBe(base);
    const flipped = input();
    flipped.body.originatesFromThirdParty.value = true;
    expect(certificateHash(flipped)).not.toBe(base);
    expect(certificateHash({ ...input(), approvedAt: '2026-12-10T11:00:01.000Z' })).not.toBe(base);
    expect(certificateHash({ ...input(), approvedBy: 'someone-else' })).not.toBe(base);
    expect(certificateHash({ ...input(), prevHash: 'a'.repeat(64) })).not.toBe(base);
  });
});

describe('approveVersion / verifyVersion', () => {
  const draft: ReportVersion = {
    versionId: 'v2',
    kind: 'initial',
    body,
    status: 'draft',
    draftedBy: 'rovo-agent',
    requestedBy: 'acc-requester',
    createdBy: 'acc-requester',
    createdAt: '2026-12-10T10:30:00.000Z',
    prevHash: null,
  };
  const prev = 'f'.repeat(64);

  it('approves with the hash of { body, approvedBy, approvedAt, prevHash }', () => {
    const approved = approveVersion(draft, 'acc-approver', '2026-12-10T11:00:00.000Z', prev);
    expect(approved).toMatchObject({ status: 'approved', approvedBy: 'acc-approver', prevHash: prev });
    expect(approved.hash).toBe(certificateHash({ ...input(), prevHash: prev }));
    expect(verifyVersion(approved, prev)).toMatchObject({ verified: true, mismatchedFields: [], prevHashMatches: true });
  });

  it('a value edited in storage is a mismatch naming the field', () => {
    const approved = approveVersion(draft, 'acc-approver', '2026-12-10T11:00:00.000Z', prev);
    const tampered = structuredClone(approved);
    (tampered.body as InitialNotification).description.value = 'Something else';
    const r = verifyVersion(tampered, prev);
    expect(r.verified).toBe(false);
    expect(r.storedHash).toBe(approved.hash);
    expect(r.computedHash).not.toBe(approved.hash);
    expect(r.mismatchedFields).toEqual(['body.description']);
  });

  it('a broken chain is a mismatch even when the version itself is intact', () => {
    const approved = approveVersion(draft, 'acc-approver', '2026-12-10T11:00:00.000Z', prev);
    expect(verifyVersion(approved, null)).toMatchObject({ verified: false, prevHashMatches: false, mismatchedFields: [] });
  });

  it('a late submission reason is stored trimmed and covered by the hash', () => {
    const plain = approveVersion(draft, 'acc-approver', '2026-12-10T11:00:00.000Z', prev);
    const late = approveVersion(draft, 'acc-approver', '2026-12-10T11:00:00.000Z', prev, '  Database outage delayed the report.  ');
    expect(late.lateSubmissionReason).toBe('Database outage delayed the report.');
    expect(late.hash).toBe(certificateHash({ ...input(), prevHash: prev, lateSubmissionReason: 'Database outage delayed the report.' }));
    expect(late.hash).not.toBe(plain.hash);
    const tampered = structuredClone(late);
    tampered.lateSubmissionReason = 'Something else entirely, edited later';
    expect(verifyVersion(tampered, prev).mismatchedFields).toEqual(['lateSubmissionReason']);
  });

  it('without a late reason the hash is the same as before (no key added)', () => {
    const approved = approveVersion(draft, 'acc-approver', '2026-12-10T11:00:00.000Z', prev);
    expect('lateSubmissionReason' in approved).toBe(false);
    expect(approved.hash).toBe(certificateHash({ ...input(), prevHash: prev }));
  });

  it('a version approved before 2.6/2.7 followed Annex II keeps verifying (the body is not re-validated)', () => {
    const old = structuredClone(draft);
    (old.body as InitialNotification).geographicalSpread = { value: ['Germany', 'France'], evidenceIds: ['E1'], status: 'verified' };
    (old.body as InitialNotification).discovery = { value: 'Monitoring alert', evidenceIds: ['E1'], status: 'verified' };
    const approved = approveVersion(old, 'acc-approver', '2026-12-10T11:00:00.000Z', prev);
    expect(verifyVersion(structuredClone(approved), prev).verified).toBe(true);
  });

  it('first approved version has prevHash null', () => {
    const approved = approveVersion(draft, 'acc-approver', '2026-12-10T11:00:00.000Z', null);
    expect(approved.prevHash).toBeNull();
    expect(verifyVersion(approved, null).verified).toBe(true);
  });
});

describe('submission hash', () => {
  const draft: ReportVersion = {
    versionId: 'v2',
    kind: 'initial',
    body: structuredClone(body),
    status: 'draft',
    draftedBy: 'rovo-agent',
    requestedBy: 'acc-requester',
    createdAt: '2026-12-10T10:30:00.000Z',
    prevHash: null,
  };
  const approved = approveVersion(draft, 'acc-approver', '2026-12-10T11:00:00.000Z', null);
  const content = (): SubmissionContent => ({
    versionId: 'v2',
    versionHash: approved.hash!,
    regulatorReference: 'BaFin-2026-0042',
    submittedAt: '2026-12-10T11:30:00.000Z',
    submittedBy: 'acc-submitter',
  });

  it('is SHA-256 of the canonical JSON of the five fields', () => {
    const c = content();
    expect(submissionHash(c)).toBe(
      sha256Hex(
        '{"regulatorReference":"BaFin-2026-0042","submittedAt":"2026-12-10T11:30:00.000Z","submittedBy":"acc-submitter",' +
          `"versionHash":"${approved.hash}","versionId":"v2"}`,
      ),
    );
    expect(createSubmission(c)).toEqual({ ...c, submissionHash: submissionHash(c) });
  });

  it('a late reason is hashed only when present (on-time hashes unchanged)', () => {
    const plain = submissionHash(content());
    const withReason = submissionHash({ ...content(), lateSubmissionReason: 'Regulator portal was unavailable.' });
    expect(withReason).not.toBe(plain);
    expect(submissionHash({ ...content(), lateSubmissionReason: undefined })).toBe(plain);
    const s = createSubmission({ ...content(), lateSubmissionReason: 'Regulator portal was unavailable.' });
    expect(verifySubmission(s, approved).verified).toBe(true);
    expect(verifySubmission({ ...s, lateSubmissionReason: 'Edited later on.' }, approved).verified).toBe(false);
  });

  it('every field is covered', () => {
    const base = submissionHash(content());
    for (const k of ['versionId', 'versionHash', 'regulatorReference', 'submittedAt', 'submittedBy'] as const) {
      expect(submissionHash({ ...content(), [k]: 'changed' })).not.toBe(base);
    }
  });

  it('verifySubmission: intact, edited, or pointing at another hash', () => {
    const s = createSubmission(content());
    expect(verifySubmission(s, approved)).toMatchObject({ verified: true, versionHashMatches: true });
    expect(verifySubmission({ ...s, regulatorReference: 'BaFin-2026-0043' }, approved)).toMatchObject({
      verified: false,
      versionHashMatches: true,
    });
    expect(verifySubmission(s, { ...approved, hash: 'f'.repeat(64) })).toMatchObject({ verified: false, versionHashMatches: false });
  });

  it('Verify integrity fails when the submission record was edited', () => {
    const s = createSubmission(content());
    expect(verifyVersion(approved, null, s)).toMatchObject({ verified: true, submission: { verified: true } });
    expect(verifyVersion(approved, null, { ...s, submittedAt: '2026-12-10T11:20:00.000Z' })).toMatchObject({
      verified: false,
      submission: { verified: false },
    });
    expect('submission' in verifyVersion(approved, null)).toBe(false);
  });
});

describe('one hash chain across report kinds', () => {
  const initialDraft: ReportVersion = {
    versionId: 'v1',
    kind: 'initial',
    body: structuredClone(body),
    status: 'draft',
    draftedBy: 'rovo-agent',
    requestedBy: 'acc-requester',
    createdAt: '2026-12-10T10:30:00.000Z',
    prevHash: null,
  };
  const initial = approveVersion(initialDraft, 'acc-approver', '2026-12-10T11:00:00.000Z', null);
  const intermediateBody = generateIntermediateSkeleton(
    createSubmission({
      versionId: 'v1',
      versionHash: initial.hash!,
      regulatorReference: 'BaFin-2026-0042',
      submittedAt: '2026-12-10T11:30:00.000Z',
      submittedBy: 'acc-submitter',
      kind: 'initial',
    }),
    ['critical-services'],
  );
  const intermediateDraft: ReportVersion = {
    ...initialDraft,
    versionId: 'v2',
    kind: 'intermediate',
    body: intermediateBody,
    createdAt: '2026-12-11T08:00:00.000Z',
  };
  // prevHash of the intermediate report = hash of the approved initial notification.
  const intermediate = approveVersion(intermediateDraft, 'acc-approver', '2026-12-11T09:00:00.000Z', initial.hash!);

  it('the intermediate report links to the approved initial notification and both verify', () => {
    expect(intermediate.prevHash).toBe(initial.hash);
    expect(verifyVersion(initial, null).verified).toBe(true);
    expect(verifyVersion(intermediate, initial.hash!).verified).toBe(true);
    expect(approvedChain([initial, intermediate])).toEqual({
      links: [
        { versionId: 'v1', hash: initial.hash, prevHash: null, linked: true },
        { versionId: 'v2', hash: intermediate.hash, prevHash: initial.hash, linked: true },
      ],
      broken: false,
    });
  });

  it('editing the initial notification after the intermediate was approved breaks the chain', () => {
    const tampered = { ...initial, hash: sha256Hex('tampered') };
    expect(verifyVersion(intermediate, tampered.hash).prevHashMatches).toBe(false);
    expect(approvedChain([tampered, intermediate]).broken).toBe(true);
  });

  it('an intermediate body edited in storage names the field', () => {
    const edited = structuredClone(intermediate);
    (edited.body as IntermediateReport).transactionsValue = { value: 1_000_000, evidenceIds: ['E1'], status: 'verified' };
    expect(verifyVersion(edited, initial.hash!)).toMatchObject({ verified: false, mismatchedFields: ['body.transactionsValue'] });
  });

  it('the submission kind is hashed when present; a record without kind (before intermediate reports) still verifies', () => {
    const c = {
      versionId: 'v2',
      versionHash: intermediate.hash!,
      regulatorReference: 'BaFin-2026-0042',
      submittedAt: '2026-12-12T08:00:00.000Z',
      submittedBy: 'acc-submitter',
    };
    expect(submissionHash({ ...c, kind: 'intermediate' })).not.toBe(submissionHash(c));
    expect(verifySubmission(createSubmission({ ...c, kind: 'intermediate' }), intermediate).verified).toBe(true);
    // a record claiming another kind than the version does not verify
    expect(verifySubmission(createSubmission({ ...c, kind: 'initial' }), intermediate)).toMatchObject({
      verified: false,
      versionHashMatches: false,
    });
    const legacy = createSubmission({ ...c, versionId: 'v1', versionHash: initial.hash! });
    expect(verifySubmission(legacy, initial).verified).toBe(true);
  });
});
