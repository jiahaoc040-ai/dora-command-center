import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fieldErrorText } from './reportRules';
import { classifyAsMajor, openCase, type MajorCriterionId, type RegulatoryCase } from './regulatoryCase';
import {
  BACKEND_FIELDS,
  completeMissingInformation,
  generateSkeleton,
  nextVersionId,
  newReportVersion,
  reportJsonSchema,
  reportKey,
  statusCounts,
  validateReportDraft,
  type InitialNotification,
} from './report';
import {
  DISCOVERY_CHOICES,
  INTERMEDIATE_ANNEX,
  isCountryCodeList,
  isFactOnly,
  REPORT_FIELDS,
  backendSourceText,
  kindVersionNumber,
  notApplicableFields,
  valueWithSpecification,
  versionLabel,
} from './reportFields';
import { ISO_3166_ALPHA2 } from './iso3166';

const entity = { name: 'NovaBank', lei: '', type: 'credit-institution', memberState: 'DE' };

function classifiedCase(): RegulatoryCase {
  const open = openCase({
    issueKey: 'NBOPS-1',
    awarenessAt: '2026-12-10T09:12:00Z',
    entity,
    entityIncidentCode: 'NB-NBOPS-1',
    now: new Date('2026-12-10T09:40:00Z'),
  });
  return classifyAsMajor(open, {
    criteria: ['critical-services', 'clients-transactions', 'geographical-spread'],
    rationale: 'Card payments unavailable.',
    decidedBy: 'account-123',
    now: new Date('2026-12-10T10:00:00Z'),
  });
}

const ctx = () => ({ regulatoryCase: classifiedCase(), evidenceIds: new Set(['E1', 'E2', 'E3', 'E4']) });

const unknown = { value: null, evidenceIds: [], status: 'unknown' as const };

/** A valid agent draft without the backend fields. */
function agentDraft(): Record<string, unknown> {
  return {
    kind: 'initial',
    description: { value: 'Card authorisation down', evidenceIds: ['E1'], status: 'verified' },
    geographicalSpread: { ...unknown },
    discovery: { value: 'monitoring systems', evidenceIds: ['E2'], status: 'verified' },
    originatesFromThirdParty: { value: false, evidenceIds: ['E3'], status: 'inferred', note: 'E3 names no vendor.' },
    bcpActivated: { ...unknown },
    otherInformation: { ...unknown },
    missingInformation: ['Member States affected: ask the payments service owner.'],
  };
}

const expectErrors = (r: ReturnType<typeof validateReportDraft>) => {
  if (r.ok) throw new Error('expected SCHEMA_INVALID');
  expect(r.errorCode).toBe('SCHEMA_INVALID');
  return r.fieldErrors.map(fieldErrorText);
};

describe('validateReportDraft: rule 1 (JSON + schema)', () => {
  it('accepts a valid draft given as a JSON string', () => {
    const r = validateReportDraft(JSON.stringify(agentDraft()), ctx());
    expect(r.ok).toBe(true);
  });

  it('a draft without "kind" takes the kind input, or initial by default (DD-2)', () => {
    const { kind: _kind, ...noKind } = agentDraft();
    for (const r of [validateReportDraft(JSON.stringify(noKind), ctx(), 'initial'), validateReportDraft(JSON.stringify(noKind), ctx())]) {
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.body.kind).toBe('initial');
    }
  });

  it('an unknown kind in the draft is named, with the kind fix', () => {
    expect(expectErrors(validateReportDraft(JSON.stringify({ ...agentDraft(), kind: 'notification' }), ctx()))).toEqual([
      'kind: the report\'s kind must be "initial" or "intermediate", not "notification"',
    ]);
  });

  it('rejects unparseable JSON', () => {
    const errors = expectErrors(validateReportDraft('{"kind": "initial",', ctx()));
    expect(errors[0]).toMatch(/not valid JSON/);
  });

  it('names the path of schema violations', () => {
    const d = agentDraft();
    (d.bcpActivated as Record<string, unknown>) = { value: 'yes', evidenceIds: ['E1'], status: 'verified' };
    delete d.discovery;
    const errors = expectErrors(validateReportDraft(d, ctx()));
    expect(errors.some((e) => e.startsWith('2.9 bcpActivated.value:'))).toBe(true);
    expect(errors.some((e) => e.startsWith('2.7 discovery: is missing'))).toBe(true);
  });

  it('rejects an unknown status value', () => {
    const d = agentDraft();
    (d.description as Record<string, unknown>).status = 'confirmed';
    const errors = expectErrors(validateReportDraft(d, ctx()));
    expect(errors.some((e) => e.startsWith('2.4 description.status:'))).toBe(true);
  });
});

describe('2.6 / 2.7 follow Annex II', () => {
  const with_ = (key: string, field: Record<string, unknown>) => ({ ...agentDraft(), [key]: field });
  const verified = (value: unknown, extra: Record<string, unknown> = {}) => ({ value, evidenceIds: ['E1'], status: 'verified', ...extra });

  it('2.6 accepts upper-case ISO 3166-1 alpha-2 codes', () => {
    expect(validateReportDraft(with_('geographicalSpread', verified(['DE', 'FR', 'NL', 'ES', 'IT'])), ctx()).ok).toBe(true);
  });

  it.each([[['Germany']], [['de']], [['XX']], [['DEU']]])('2.6 rejects %j', (value) => {
    const errors = expectErrors(validateReportDraft(with_('geographicalSpread', verified(value)), ctx()));
    expect(errors.some((e) => e.startsWith('2.6 geographicalSpread.value.0:') && e.includes('ISO 3166-1 alpha-2'))).toBe(true);
  });

  it('2.7 accepts each Annex II value, copied exactly', () => {
    for (const v of DISCOVERY_CHOICES.filter((c) => c !== 'other')) {
      expect(validateReportDraft(with_('discovery', verified(v)), ctx()).ok).toBe(true);
    }
  });

  it('2.7 rejects free text', () => {
    const errors = expectErrors(validateReportDraft(with_('discovery', verified('Monitoring alert')), ctx()));
    expect(errors.some((e) => e.startsWith('2.7 discovery.value:'))).toBe(true);
  });

  it('2.7 "other" requires otherSpecification, which is allowed only with "other"', () => {
    expect(validateReportDraft(with_('discovery', verified('other', { otherSpecification: 'Reported by a journalist' })), ctx()).ok).toBe(true);
    expect(expectErrors(validateReportDraft(with_('discovery', verified('other')), ctx())).some((e) => e.startsWith('2.7 discovery.otherSpecification: value "other" requires'))).toBe(true);
    expect(
      expectErrors(validateReportDraft(with_('discovery', verified('staff', { otherSpecification: 'x' })), ctx())).some((e) =>
        e.startsWith('2.7 discovery.otherSpecification: otherSpecification is only allowed'),
      ),
    ).toBe(true);
  });

  it('the ISO list has 249 unique, upper-case codes', () => {
    expect(ISO_3166_ALPHA2).toHaveLength(249);
    expect(new Set(ISO_3166_ALPHA2).size).toBe(249);
    expect(ISO_3166_ALPHA2.every((c) => /^[A-Z]{2}$/.test(c))).toBe(true);
    expect(ISO_3166_ALPHA2).toEqual(expect.arrayContaining(['DE', 'FR', 'NL', 'ES', 'IT', 'AT', 'GR']));
  });

  it('display helpers', () => {
    expect(isCountryCodeList(['DE', 'FR'])).toBe(true);
    expect(isCountryCodeList(['Germany', 'France'])).toBe(false);
    expect(valueWithSpecification({ value: 'other', otherSpecification: 'Press', evidenceIds: [], status: 'verified' })).toBe('other: Press');
    expect(valueWithSpecification({ value: 'staff', evidenceIds: [], status: 'verified' })).toBe('staff');
  });
});

describe("2.6 is conditional on the 'Geographical spread' criterion (Annex II: Yes, if 'Geographical spread' threshold is met)", () => {
  /** The same case, classified on other criteria. */
  const ctxWith = (criteria: MajorCriterionId[]) => {
    const c = ctx();
    return { ...c, regulatoryCase: { ...c.regulatoryCase, classification: { ...c.regulatoryCase.classification!, criteria } } };
  };
  const withoutSpread = () => ctxWith(['clients-transactions', 'critical-services']);

  it('2.6 is the only initial field with a criterion', () => {
    expect(REPORT_FIELDS.filter((f) => f.criterion).map((f) => [f.annex, f.criterion])).toEqual([['2.6', 'geographical-spread']]);
  });

  it('criterion not met: a value is rejected with SCHEMA_INVALID and a fix like 3.20', () => {
    const d = agentDraft();
    d.geographicalSpread = { value: ['AT', 'DE'], evidenceIds: ['E1'], status: 'verified' };
    const r = validateReportDraft(d, withoutSpread());
    if (r.ok) throw new Error('expected SCHEMA_INVALID');
    expect(r.errorCode).toBe('SCHEMA_INVALID');
    expect(r.fieldErrors).toEqual([
      {
        field: '2.6 geographicalSpread',
        problem: 'is not applicable: the ‘Geographical spread’ criterion was not met',
        fix: "2.6 applies only when the 'Geographical spread' criterion was met; this case was classified on: Clients, financial counterparts and transactions affected, Critical services affected. Leave 2.6 empty (not applicable).",
      },
    ]);
  });

  it('criterion not met: left out, or empty, the backend sets 2.6 to not-applicable, not counted as unknown', () => {
    const left = agentDraft();
    delete left.geographicalSpread;
    for (const d of [left, agentDraft()]) {
      const r = validateReportDraft(d, withoutSpread());
      if (!r.ok) throw new Error(JSON.stringify(r.fieldErrors));
      const body = r.body as InitialNotification;
      expect(body.geographicalSpread).toEqual({
        value: null,
        evidenceIds: [],
        status: 'not-applicable',
        note: 'The ‘Geographical spread’ classification criterion was not met',
      });
      expect(statusCounts(body).unknown).toBe(2);
      expect(body.missingInformation.some((m) => /2\.6/.test(m))).toBe(false);
    }
  });

  it('criterion not met: an agent cannot set not-applicable on 2.6 any other way than leaving it out (overwritten)', () => {
    const d = agentDraft();
    d.geographicalSpread = { value: null, evidenceIds: [], status: 'not-applicable' };
    const r = validateReportDraft(d, withoutSpread());
    expect(r.ok).toBe(true);
  });

  it('criterion met: 2.6 is required', () => {
    const d = agentDraft();
    delete d.geographicalSpread;
    const r = validateReportDraft(d, ctx());
    if (r.ok) throw new Error('expected SCHEMA_INVALID');
    expect(r.fieldErrors).toEqual([
      expect.objectContaining({ field: '2.6 geographicalSpread', problem: 'is missing' }),
    ]);
  });

  it('criterion met: 2.6 with codes is stored; status not-applicable is rejected', () => {
    const d = agentDraft();
    d.geographicalSpread = { value: ['AT', 'DE'], evidenceIds: ['E1'], status: 'verified' };
    const r = validateReportDraft(d, ctx());
    if (!r.ok) throw new Error(JSON.stringify(r.fieldErrors));
    expect((r.body as InitialNotification).geographicalSpread.value).toEqual(['AT', 'DE']);

    d.geographicalSpread = { value: null, evidenceIds: [], status: 'not-applicable' };
    expect(expectErrors(validateReportDraft(d, ctx())).join('\n')).toMatch(/2\.6 geographicalSpread.*not-applicable/);
  });

  it('the skeleton marks 2.6 not-applicable unless the criterion was met, and passes its own validation', () => {
    const evidence = [{ id: 'E1', source: 'jira-issue', title: 'NBOPS-1', excerpt: 'x' }];
    const c = withoutSpread();
    const s = generateSkeleton(c.regulatoryCase, evidence);
    expect(s.geographicalSpread.status).toBe('not-applicable');
    expect(validateReportDraft(s, c)).toEqual({ ok: true, body: s });
    expect(generateSkeleton(ctx().regulatoryCase, evidence).geographicalSpread.status).toBe('unknown');
  });

  it('schema.json: 2.6 is optional, like the backend fields', () => {
    const schema = reportJsonSchema() as { required: string[] };
    expect(schema.required).not.toContain('geographicalSpread');
    expect(schema.required).toContain('discovery');
  });
});

describe("3.13 / 3.14 depend on 'Reputational impact' and stay outside the MVP", () => {
  it('both carry the criterion and have no JSON key (shown as not assessed)', () => {
    const rows = INTERMEDIATE_ANNEX.filter((e) => e.annex === '3.13' || e.annex === '3.14');
    expect(rows.map((e) => [e.annex, e.criterion, e.key])).toEqual([
      ['3.13', 'reputational-impact', undefined],
      ['3.14', 'reputational-impact', undefined],
    ]);
  });

  it('they are never in notApplicableFields, whatever the criteria', () => {
    expect(notApplicableFields('intermediate', []).map((f) => f.annex)).toEqual(['3.18', '3.19', '3.20']);
    expect(notApplicableFields('intermediate', ['reputational-impact']).map((f) => f.annex)).toEqual(['3.18', '3.19', '3.20']);
  });
});

describe('validateReportDraft: rule 2 (evidence ids exist)', () => {
  it('rejects ids that are not in the registry and lists the valid ones', () => {
    const d = agentDraft();
    (d.description as Record<string, unknown>).evidenceIds = ['E1', 'E9'];
    const errors = expectErrors(validateReportDraft(d, ctx()));
    expect(errors).toEqual(['2.4 description.evidenceIds: "E9" is not in the evidence registry']);
  });
});

describe('validateReportDraft: rule 3 (status consistency)', () => {
  it('verified without evidence is rejected', () => {
    const d = agentDraft();
    (d.discovery as Record<string, unknown>).evidenceIds = [];
    expect(expectErrors(validateReportDraft(d, ctx()))).toEqual([
      '2.7 discovery: status "verified" must cite at least one evidence id',
    ]);
  });

  it('inferred needs evidence and a note', () => {
    const d = agentDraft();
    d.originatesFromThirdParty = { value: true, evidenceIds: [], status: 'inferred' };
    const errors = expectErrors(validateReportDraft(d, ctx()));
    expect(errors).toContain('2.8 originatesFromThirdParty: status "inferred" must cite at least one evidence id');
    expect(errors).toContain('2.8 originatesFromThirdParty: cannot be inferred without a note');
  });

  it('verified with a null or empty value is rejected', () => {
    const d = agentDraft();
    d.geographicalSpread = { value: [], evidenceIds: ['E1'], status: 'verified' };
    expect(expectErrors(validateReportDraft(d, ctx()))).toEqual([
      '2.6 geographicalSpread: status "verified" requires a non-empty value',
    ]);
  });

  it('unknown must have value null and no evidence ids', () => {
    const d = agentDraft();
    d.bcpActivated = { value: false, evidenceIds: ['E2'], status: 'unknown' };
    const errors = expectErrors(validateReportDraft(d, ctx()));
    expect(errors).toEqual([
      '2.9 bcpActivated: status "unknown" requires value null',
      '2.9 bcpActivated: status "unknown" requires an empty evidenceIds list',
    ]);
  });

  it('false is a value, not a missing one', () => {
    const r = validateReportDraft(agentDraft(), ctx());
    expect(r.ok && (r.body as InitialNotification).originatesFromThirdParty.value).toBe(false);
  });
});

describe('validateReportDraft: rule 4 (backend overwrite)', () => {
  it('overwrites backend fields sent by the agent', () => {
    const d = {
      ...agentDraft(),
      incidentReferenceCode: { value: 'MADE-UP', evidenceIds: ['E1'], status: 'verified' },
      detectedAt: { value: '2020-01-01T00:00:00Z', evidenceIds: ['E1'], status: 'verified' },
      classifiedMajorAt: { value: null, evidenceIds: [], status: 'unknown' },
      classificationCriteria: { value: ['data-losses'], evidenceIds: ['E1'], status: 'inferred', note: 'x' },
    };
    const r = validateReportDraft(d, ctx());
    if (!r.ok) throw new Error(r.fieldErrors.map(fieldErrorText).join('\n'));
    const body = r.body as InitialNotification;
    expect(body.incidentReferenceCode).toMatchObject({ value: 'NB-NBOPS-1', status: 'verified', evidenceIds: [] });
    expect(body.detectedAt.value).toBe('2026-12-10T09:12:00.000Z');
    expect(body.classifiedMajorAt.value).toBe('2026-12-10T10:00:00.000Z');
    expect(body.classificationCriteria.value).toEqual(['clients-transactions', 'geographical-spread', 'critical-services']);
  });

  it('fills backend fields the agent left out', () => {
    const r = validateReportDraft(agentDraft(), ctx());
    if (!r.ok) throw new Error(r.fieldErrors.map(fieldErrorText).join('\n'));
    for (const k of BACKEND_FIELDS) expect((r.body as InitialNotification)[k].status).toBe('verified');
  });

  it('does not check evidence ids on backend fields (they are replaced)', () => {
    const d = { ...agentDraft(), incidentReferenceCode: { value: 'X', evidenceIds: ['E99'], status: 'verified' } };
    expect(validateReportDraft(d, ctx()).ok).toBe(true);
  });
});

describe('rule 5: missingInformation', () => {
  it('adds unknown fields not already mentioned, keeps agent entries, dedupes', () => {
    const d = agentDraft();
    d.missingInformation = [
      'Member States affected (Annex I 2.6): ask the payments service owner.',
      '  member states affected (annex i 2.6): ask the payments service owner. ',
      'bcpActivated: ask the BCM.',
    ];
    const r = validateReportDraft(d, ctx());
    if (!r.ok) throw new Error(r.fieldErrors.map(fieldErrorText).join('\n'));
    // An entry citing "Annex I 2.1" would not count for 2.10.
    expect(r.body.missingInformation).toEqual([
      'Member States affected (Annex I 2.6): ask the payments service owner.',
      'bcpActivated: ask the BCM.',
      'Other relevant information (Annex I 2.10): not supported by collected evidence',
    ]);
  });

  it('completeMissingInformation is idempotent', () => {
    const r = validateReportDraft(agentDraft(), ctx());
    if (!r.ok) throw new Error('invalid');
    expect(completeMissingInformation(r.body)).toEqual(r.body.missingInformation);
  });
});

describe('generateSkeleton', () => {
  const evidence = [
    { id: 'E1', source: 'jira-issue', title: 'NBOPS-1: Card authorisation down', excerpt: 'Declines since 09:05.' },
    { id: 'E2', source: 'jira-comment', title: 'Comment', excerpt: 'Paged on-call.' },
  ];

  it('fills backend fields and the description, the rest unknown', () => {
    const s = generateSkeleton(classifiedCase(), evidence);
    expect(s.incidentReferenceCode.value).toBe('NB-NBOPS-1');
    expect(s.description).toMatchObject({
      value: 'NBOPS-1: Card authorisation down\n\nDeclines since 09:05.',
      evidenceIds: ['E1'],
      status: 'verified',
    });
    expect(statusCounts(s)).toEqual({ verified: 5, inferred: 0, unknown: 5 });
    expect(s.missingInformation).toHaveLength(5);
  });

  it('passes its own validation unchanged', () => {
    const c = ctx();
    const s = generateSkeleton(c.regulatoryCase, evidence);
    const r = validateReportDraft(s, c);
    expect(r).toEqual({ ok: true, body: s });
  });

  it('marks the description unknown without an incident evidence item', () => {
    const s = generateSkeleton(classifiedCase(), evidence.slice(1));
    expect(s.description.status).toBe('unknown');
    expect(statusCounts(s).unknown).toBe(6);
  });
});

describe('versions', () => {
  it('nextVersionId continues after the highest vN', () => {
    expect(nextVersionId([])).toBe('v1');
    expect(nextVersionId(['v1', 'v2'])).toBe('v3');
    expect(nextVersionId(['v3', 'v1', 'junk'])).toBe('v4');
  });

  it('reportKey matches report:{issueKey}:{versionId}', () => {
    expect(reportKey('NBOPS-1', 'v2')).toBe('report:NBOPS-1:v2');
  });

  it('newReportVersion is a draft with no previous hash', () => {
    const body = generateSkeleton(classifiedCase(), []) as InitialNotification;
    expect(newReportVersion('v1', body, 'rovo-agent', '2026-12-10T10:30:00.000Z', { createdBy: 'acc-1', requestedBy: 'acc-1' })).toEqual({
      versionId: 'v1',
      kind: 'initial',
      body,
      status: 'draft',
      draftedBy: 'rovo-agent',
      createdBy: 'acc-1',
      requestedBy: 'acc-1',
      createdAt: '2026-12-10T10:30:00.000Z',
      prevHash: null,
    });
  });
});

describe('dora-report-skill references', () => {
  const dir = join(__dirname, '..', '..', 'skills', 'dora-report-skill');

  it('schema.json matches the zod schema', () => {
    const file = JSON.parse(readFileSync(join(dir, 'references', 'schema.json'), 'utf8'));
    expect(file).toEqual(reportJsonSchema());
  });

  it('example-report.json validates against a registry with E1-E4', () => {
    const example = readFileSync(join(dir, 'references', 'example-report.json'), 'utf8');
    const r = validateReportDraft(example, ctx());
    if (!r.ok) throw new Error(r.fieldErrors.map(fieldErrorText).join('\n'));
    expect(statusCounts(r.body)).toEqual({ verified: 7, inferred: 1, unknown: 2 });
  });

  it('SKILL.md frontmatter: name equals the folder, description >= 50 chars, tools listed', () => {
    const md = readFileSync(join(dir, 'SKILL.md'), 'utf8');
    const front = /^---\n([\s\S]*?)\n---\n/.exec(md)?.[1] ?? '';
    const get = (k: string) => new RegExp(`^${k}: (.*)$`, 'm').exec(front)?.[1] ?? '';
    expect(get('name')).toBe('dora-report-skill');
    expect(get('description').length).toBeGreaterThanOrEqual(50);
    expect(get('description').length).toBeLessThanOrEqual(1024);
    expect(get('allowed-tools').split(' ').sort()).toEqual(['get-case-context', 'save-report-draft']);
    expect(md.split('\n').length).toBeLessThanOrEqual(500);
  });
});

describe('fact-only fields (inferenceAllowed: false)', () => {
  const draftWith = (bcpActivated: Record<string, unknown>) => ({ ...agentDraft(), bcpActivated });

  it('the lists follow the Annex II "whether ... happened / activated / reported" fields', () => {
    expect(REPORT_FIELDS.filter(isFactOnly).map((f) => f.annex)).toEqual(['2.9']);
    expect(INTERMEDIATE_ANNEX.filter(isFactOnly).map((f) => f.annex)).toEqual([
      '3.4', '3.5', '3.6', '3.7', '3.8', '3.9', '3.10', '3.11', '3.13', '3.18', '3.20', '3.30', '3.31', '3.33', '3.34',
    ]);
  });

  it('2.9 cannot be inferred', () => {
    const errors = expectErrors(validateReportDraft(draftWith({ value: false, evidenceIds: ['E1'], status: 'inferred', note: 'E1 says nothing about the BCP.' }), ctx()));
    expect(errors).toEqual(['2.9 bcpActivated: is fact-only: it cannot be inferred']);
  });

  it('2.9 verified with a note that reads as an inference is rejected (second line of defence)', () => {
    for (const note of ['No evidence of a BCP activation.', 'Not mentioned in the comments.', 'The rollback implies the plan was used.', 'Likely activated.']) {
      const errors = expectErrors(validateReportDraft(draftWith({ value: true, evidenceIds: ['E1'], status: 'verified', note }), ctx()));
      expect(errors[0]).toMatch(/^2\.9 bcpActivated\.note: is fact-only, and the note reads as an inference/);
    }
  });

  it('2.9 verified when the evidence states it, or unknown, is accepted; 2.8 stays inferable', () => {
    expect(validateReportDraft(draftWith({ value: true, evidenceIds: ['E1'], status: 'verified', note: 'E1: "BCP invoked at 09:20".' }), ctx()).ok).toBe(true);
    expect(validateReportDraft(draftWith({ value: true, evidenceIds: ['E1'], status: 'verified' }), ctx()).ok).toBe(true);
    // agentDraft() has 2.8 inferred and 2.9 unknown
    expect(validateReportDraft(agentDraft(), ctx()).ok).toBe(true);
  });
});

describe('display: per-kind version numbers and backend sources', () => {
  const kinds = { v1: 'initial', v2: 'initial', v3: 'intermediate', v4: 'intermediate', v5: 'initial' } as const;

  it('numbers versions per kind; the stored id is unchanged', () => {
    expect(versionLabel({ versionId: 'v3', kind: 'intermediate' }, kinds)).toBe('Intermediate report v1');
    expect(versionLabel({ versionId: 'v4', kind: 'intermediate' }, kinds)).toBe('Intermediate report v2');
    expect(versionLabel({ versionId: 'v2', kind: 'initial' }, kinds)).toBe('Initial notification v2');
    expect(versionLabel({ versionId: 'v5', kind: 'initial' }, kinds)).toBe('Initial notification v3');
    // a version not yet in the map counts itself
    expect(kindVersionNumber('v6', 'intermediate', kinds)).toBe(3);
    expect(versionLabel({ versionId: 'v1', kind: 'initial' }, {})).toBe('Initial notification v1');
  });

  it('backend fields name their source instead of evidence ids', () => {
    const f = (evidenceIds: string[]) => ({ value: 'x', evidenceIds, status: 'verified' as const });
    for (const key of ['incidentReferenceCode', 'detectedAt', 'classifiedMajorAt', 'classificationCriteria']) {
      expect(backendSourceText('initial', key, f([]), kinds)).toBe('Source: regulatory case record');
    }
    expect(backendSourceText('initial', 'description', f(['E1']), kinds)).toBeNull();
    expect(backendSourceText('intermediate', 'competentAuthorityReference', f(['submission:v2']), kinds)).toBe('Source: submission v2');
    expect(backendSourceText('intermediate', 'duration', f(['E1', 'E2']), kinds)).toBe('Computed: recovery − occurrence');
    expect(backendSourceText('intermediate', 'occurredAt', f(['E1']), kinds)).toBeNull();
  });
});
