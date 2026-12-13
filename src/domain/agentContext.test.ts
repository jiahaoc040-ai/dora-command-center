import { describe, expect, it } from 'vitest';
import { buildCaseContext, contextAccountId, isDuplicateSave, resolveIssueKey, saveError } from './agentContext';
import type { EvidenceRecord } from './evidence';
import { classifyAsMajor, openCase } from './regulatoryCase';
import { resolveReportingCalendarConfig } from './deadlines';

const CAL = resolveReportingCalendarConfig({});

describe('resolveIssueKey', () => {
  it('prefers the issue in context over the LLM input', () => {
    expect(resolveIssueKey({ issueKey: 'OTHER-9', context: { jira: { issueKey: 'NBOPS-1' } } })).toEqual({
      issueKey: 'NBOPS-1',
      source: 'context',
    });
  });

  it('falls back to the browse URL when the context issueKey is not a key', () => {
    const payload = { context: { jira: { issueKey: 10071, url: 'https://x.atlassian.net/browse/NBOPS-12?focused=1' } } };
    expect(resolveIssueKey(payload)).toEqual({ issueKey: 'NBOPS-12', source: 'context' });
  });

  it('uses the input only without an issue in context', () => {
    expect(resolveIssueKey({ issueKey: ' nbops-3 ', context: {} })).toEqual({ issueKey: 'NBOPS-3', source: 'input' });
  });

  it('returns null without a usable key', () => {
    expect(resolveIssueKey({ issueKey: 'not a key' })).toBeNull();
    expect(resolveIssueKey(undefined)).toBeNull();
  });
});

describe('buildCaseContext', () => {
  const entity = { name: 'NovaBank', lei: '', type: 'credit-institution', memberState: 'DE' };
  const open = openCase({
    issueKey: 'NBOPS-1',
    awarenessAt: '2026-12-10T09:12:00Z',
    entity,
    entityIncidentCode: 'NB-NBOPS-1',
    now: new Date('2026-12-10T09:40:00Z'),
  });
  const classified = classifyAsMajor(open, {
    criteria: ['reputational-impact', 'critical-services', 'economic-impact'],
    rationale: 'Card payments unavailable.',
    decidedBy: 'acc',
    now: new Date('2026-12-10T10:00:00Z'),
  });
  const evidence: EvidenceRecord = {
    collectedAt: '2026-12-10T10:05:00.000Z',
    collectedBy: 'acc',
    items: [
      {
        id: 'E1',
        source: 'jira-issue',
        ref: 'NBOPS-1',
        url: '/browse/NBOPS-1',
        title: 'NBOPS-1: Card authorisation down',
        excerpt: 'Declines since 09:05.',
        capturedAt: '2026-12-10T10:05:00.000Z',
        contentHash: 'abc',
      },
    ],
    warnings: [{ source: 'confluence-page', message: 'Search failed: 403' }],
  };

  it('returns the classification criteria and the not-applicable threshold fields', () => {
    expect(buildCaseContext('NBOPS-1', classified, evidence, CAL)).toMatchObject({
      classificationCriteria: ['reputational-impact', 'critical-services', 'economic-impact'],
      notApplicableFields: [
        { field: '2.6 geographicalSpread', criterion: 'geographical-spread' },
        { field: '3.18 memberStateImpactTypes', criterion: 'geographical-spread' },
        { field: '3.19 memberStateImpactDescription', criterion: 'geographical-spread' },
        { field: '3.20 dataLosses', criterion: 'data-losses' },
      ],
    });
  });

  it('returns structured errors when the case is not ready', () => {
    expect(buildCaseContext('NBOPS-1', null, evidence, CAL)).toMatchObject({ ok: false, errorCode: 'CASE_NOT_OPEN' });
    expect(buildCaseContext('NBOPS-1', open, evidence, CAL)).toMatchObject({ ok: false, errorCode: 'CASE_NOT_CLASSIFIED' });
    expect(buildCaseContext('NBOPS-1', classified, null, CAL)).toMatchObject({
      ok: false,
      errorCode: 'EVIDENCE_NOT_COLLECTED',
    });
    expect(buildCaseContext('NBOPS-1', classified, { ...evidence, items: [] }, CAL)).toMatchObject({
      errorCode: 'EVIDENCE_NOT_COLLECTED',
    });
  });

  it('returns the case, deadlines and evidence', () => {
    const r = buildCaseContext('NBOPS-1', { ...classified, reportVersionIds: ['v1', 'v2'] }, evidence, CAL);
    if (!r.ok) throw new Error(r.message);
    expect(r.case.classification.criteria).toEqual([
      { id: 'reputational-impact', label: 'Reputational impact' },
      { id: 'critical-services', label: 'Critical services affected' },
      { id: 'economic-impact', label: 'Economic impact' },
    ]);
    // Initial: 4h after classification, capped at 24h after awareness.
    expect(r.deadlines.initial).toBe('2026-12-10T14:00:00.000Z');
    expect(r.evidence.items).toEqual([
      {
        id: 'E1',
        source: 'jira-issue',
        title: 'NBOPS-1: Card authorisation down',
        url: '/browse/NBOPS-1',
        excerpt: 'Declines since 09:05.',
      },
    ]);
    expect(r.evidence.warnings).toEqual(['confluence-page: Search failed: 403']);
    expect(r.backendSetFields).toEqual({
      initial: ['incidentReferenceCode', 'detectedAt', 'classifiedMajorAt', 'classificationCriteria'],
      intermediate: ['competentAuthorityReference', 'duration'],
    });
    expect(r.latestReportVersionId).toBe('v2');
    expect(r.initialSubmission).toBeNull();
    expect(r.nextReport).toBe('initial');
  });

  it('after the initial submission: its reference, nextReport intermediate, intermediate deadline from submission', () => {
    const submission = {
      versionId: 'v2',
      versionHash: 'a'.repeat(64),
      regulatorReference: 'BaFin-2026-0042',
      submittedAt: '2026-12-10T12:00:00.000Z',
      submittedBy: 'acc-submitter',
      submissionHash: 'b'.repeat(64),
      kind: 'initial' as const,
    };
    const r = buildCaseContext('NBOPS-1', { ...classified, reportVersionIds: ['v1', 'v2'], submissions: [submission] }, evidence, CAL);
    if (!r.ok) throw new Error(r.message);
    expect(r.initialSubmission).toEqual({ versionId: 'v2', regulatorReference: 'BaFin-2026-0042', submittedAt: '2026-12-10T12:00:00.000Z' });
    expect(r.nextReport).toBe('intermediate');
    expect(r.deadlines.intermediate).toBe('2026-12-13T12:00:00.000Z');
    expect(r.deadlines.intermediateBasis).toBe('submitted');
  });
});

describe('contextAccountId', () => {
  it('principal.accountId first, then accountId', () => {
    expect(contextAccountId({ installContext: 'ari', principal: { accountId: 'acc-1' }, accountId: 'acc-2' })).toEqual({
      accountId: 'acc-1',
      source: 'context.principal',
    });
    expect(contextAccountId({ accountId: 'acc-2' })).toEqual({ accountId: 'acc-2', source: 'context.accountId' });
  });

  it('null without a usable id', () => {
    expect(contextAccountId({ principal: { accountId: '  ' } })).toBeNull();
    expect(contextAccountId({ principal: {} })).toBeNull();
    expect(contextAccountId(undefined)).toBeNull();
  });
});

describe('save-report-draft results', () => {
  it('saveError: outcome first, every field error listed, then the instruction', () => {
    const e = saveError('SCHEMA_INVALID', '', [
      { field: '2.9 bcpActivated', problem: 'cannot be inferred without a note', fix: 'Add a note.' },
      { field: '2.6 geographicalSpread.value.0', problem: 'must be an ISO 3166-1 alpha-2 country code', fix: 'Use "DE".' },
    ]);
    expect(e.message).toBe(
      'Draft NOT saved. Fix: 2.9 bcpActivated: cannot be inferred without a note; 2.6 geographicalSpread.value.0: must be an ISO 3166-1 alpha-2 country code. Correct these fields and send the corrected JSON once; do not send it again unchanged. Do not claim the draft was saved.',
    );
    expect(e.retryable).toBe(true);
    expect(saveError('CASE_NOT_OPEN', 'No case.')).toEqual({
      ok: false,
      errorCode: 'CASE_NOT_OPEN',
      message: 'Draft NOT saved. No case. Do not call save-report-draft again; tell the user why. Do not claim the draft was saved.',
      fieldErrors: [],
      retryable: false,
    });
  });

  it('saveError: only SCHEMA_INVALID with field errors is retryable; platform errors say try later', () => {
    const fe = [{ field: 'kind', problem: 'p', fix: 'f' }];
    expect(saveError('SCHEMA_INVALID', 'no fields').retryable).toBe(false);
    for (const code of ['NO_ISSUE', 'USER_UNKNOWN', 'FORBIDDEN', 'CASE_NOT_OPEN', 'CASE_NOT_CLASSIFIED', 'EVIDENCE_NOT_COLLECTED', 'INITIAL_NOT_SUBMITTED'] as const) {
      const e = saveError(code, 'Reason.', code === 'CASE_NOT_OPEN' ? fe : []);
      expect(e.retryable).toBe(false);
      expect(e.message).toMatch(/Do not call save-report-draft again; tell the user why\. Do not claim the draft was saved\.$/);
    }
    for (const code of ['STORAGE_ERROR', 'INTERNAL_ERROR'] as const) {
      const e = saveError(code, 'KVS unavailable');
      expect(e.retryable).toBe(false);
      expect(e.message).toBe('Draft NOT saved. KVS unavailable Do not call save-report-draft again; tell the user to try again later. Do not claim the draft was saved.');
    }
  });

  it('no failure message suggests that a draft exists', () => {
    for (const code of ['SCHEMA_INVALID', 'STORAGE_ERROR', 'INTERNAL_ERROR', 'CASE_NOT_OPEN'] as const) {
      const m = saveError(code, 'Reason.', code === 'SCHEMA_INVALID' ? [{ field: 'kind', problem: 'p', fix: 'f' }] : []).message;
      expect(m).not.toMatch(/previous call|existing draft|already saved|review the draft/i);
    }
  });

  it('isDuplicateSave: same hash within 60 s of the last call', () => {
    const last = { hash: 'h1', at: '2026-12-12T09:00:00.000Z', versionId: 'v1' };
    expect(isDuplicateSave(last, 'h1', new Date('2026-12-12T09:00:59.999Z'))).toBe(true);
    expect(isDuplicateSave(last, 'h1', new Date('2026-12-12T09:01:00.000Z'))).toBe(false);
    expect(isDuplicateSave(last, 'h2', new Date('2026-12-12T09:00:10.000Z'))).toBe(false);
    expect(isDuplicateSave(null, 'h1', new Date('2026-12-12T09:00:10.000Z'))).toBe(false);
  });

  it('isDuplicateSave: a record without a saved version (old records, written before validation) never matches', () => {
    expect(isDuplicateSave({ hash: 'h1', at: '2026-12-12T09:00:00.000Z' }, 'h1', new Date('2026-12-12T09:00:10.000Z'))).toBe(false);
  });
});
