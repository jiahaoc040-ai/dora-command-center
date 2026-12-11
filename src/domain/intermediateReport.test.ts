import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fieldErrorText } from './reportRules';
import {
  computeDuration,
  formatDdHhMm,
  generateIntermediateSkeleton,
  INITIAL_NOT_SUBMITTED_MESSAGE,
  intermediateJsonSchema,
} from './intermediateReport';
import { classifyAsMajor, openCase, type RegulatoryCase } from './regulatoryCase';
import { statusCounts, validateReportDraft, type IntermediateReport } from './report';
import { durationText, INTERMEDIATE_ANNEX, INTERMEDIATE_FIELDS } from './reportFields';
import type { Submission } from './submission';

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
    // The NovaBank demo classification: no data losses, so 3.20 is not applicable.
    criteria: ['clients-transactions', 'geographical-spread', 'critical-services'],
    rationale: 'SEPA Instant Payments unavailable.',
    decidedBy: 'account-123',
    now: new Date('2026-12-10T10:00:00Z'),
  });
}

const initialSubmission: Submission = {
  versionId: 'v2',
  versionHash: 'a'.repeat(64),
  regulatorReference: 'BaFin-2026-0042',
  submittedAt: '2026-12-10T12:00:00.000Z',
  submittedBy: 'acc-submitter',
  submissionHash: 'c'.repeat(64),
  kind: 'initial',
};

const ctx = (submission: Submission | null = initialSubmission) => ({
  regulatoryCase: classifiedCase(),
  evidenceIds: new Set(['E1', 'E2', 'E3', 'E4']),
  initialSubmission: submission,
});

const unknown = () => ({ value: null, evidenceIds: [], status: 'unknown' as const });

/** A valid agent draft: demo-like values, the transaction value unknown. */
function agentDraft(): Record<string, unknown> {
  return {
    kind: 'intermediate',
    occurredAt: { value: '2026-12-10T09:12:00Z', evidenceIds: ['E1'], status: 'verified' },
    recoveredAt: { value: '2026-12-10T10:50:00Z', evidenceIds: ['E2'], status: 'verified' },
    clientsAffected: unknown(),
    clientsAffectedPercent: unknown(),
    transactionsAffected: { value: 48000, evidenceIds: ['E1'], status: 'verified', note: 'Approximately 48,000' },
    transactionsAffectedPercent: unknown(),
    transactionsValue: unknown(),
    serviceDowntime: { value: '00:01:38', evidenceIds: ['E1', 'E2'], status: 'inferred', note: 'Start in E1, recovery in E2.' },
    memberStateImpactTypes: { value: ['clients'], evidenceIds: ['E1'], status: 'verified' },
    memberStateImpactDescription: {
      value: 'Customers in Germany, France, the Netherlands, Spain and Italy could not send SEPA Instant Payments.',
      evidenceIds: ['E1'],
      status: 'verified',
    },
    dataLosses: unknown(),
    criticalServicesAffected: { value: 'SEPA Instant Payments, a critical function', evidenceIds: ['E1'], status: 'verified' },
    incidentTypes: { value: ['System failure'], evidenceIds: ['E3'], status: 'inferred', note: 'Connection pool exhausted after a config change.' },
    otherAuthoritiesReported: unknown(),
    temporaryActionsDescription: { value: 'Connection pool configuration rolled back to 200.', evidenceIds: ['E2'], status: 'verified' },
    missingInformation: [],
  };
}

const errorsOf = (r: ReturnType<typeof validateReportDraft>) => {
  if (r.ok) throw new Error('expected SCHEMA_INVALID');
  return r.fieldErrors.map(fieldErrorText);
};
const bodyOf = (r: ReturnType<typeof validateReportDraft>) => {
  if (!r.ok) throw new Error(r.fieldErrors.map(fieldErrorText).join('\n'));
  return r.body as IntermediateReport;
};

describe('Annex I field catalogue (Implementing Regulation (EU) 2025/302)', () => {
  it('lists 3.1-3.35 in order; 17 are in the MVP', () => {
    expect(INTERMEDIATE_ANNEX.map((e) => e.annex)).toEqual(Array.from({ length: 35 }, (_, i) => `3.${i + 1}`));
    expect(INTERMEDIATE_FIELDS.map((f) => f.annex)).toEqual([
      '3.1', '3.2', '3.3', '3.4', '3.5', '3.9', '3.10', '3.11', '3.15', '3.16', '3.18', '3.19', '3.20', '3.22', '3.23', '3.31', '3.34',
    ]);
    expect(INTERMEDIATE_ANNEX.find((e) => e.annex === '3.15')?.label).toBe('Duration of the major ICT-related incident');
  });
});

describe('intermediate schema', () => {
  it('accepts a valid draft and keeps the kind', () => {
    const body = bodyOf(validateReportDraft(JSON.stringify(agentDraft()), ctx()));
    expect(body.kind).toBe('intermediate');
    expect(body.transactionsAffected.value).toBe(48000);
  });

  it('Annex II field types: ISO 8601 UTC, integers, percentages with 1 decimal, DD:HH:MM, official choices', () => {
    const d = agentDraft();
    d.occurredAt = { value: '10 Dec 09:12', evidenceIds: ['E1'], status: 'verified' };
    d.recoveredAt = { value: '2026-12-10T10:50:00+01:00', evidenceIds: ['E2'], status: 'verified' };
    d.transactionsAffected = { value: 48000.5, evidenceIds: ['E1'], status: 'verified' };
    d.clientsAffectedPercent = { value: 2.45, evidenceIds: ['E1'], status: 'verified' };
    d.transactionsAffectedPercent = { value: 101, evidenceIds: ['E1'], status: 'verified' };
    d.transactionsValue = { value: -1, evidenceIds: ['E1'], status: 'verified' };
    d.serviceDowntime = { value: '1h 38m', evidenceIds: ['E1'], status: 'verified' };
    d.incidentTypes = { value: ['Outage'], evidenceIds: ['E3'], status: 'verified' };
    const errors = errorsOf(validateReportDraft(d, ctx())).join('\n');
    for (const key of [
      'occurredAt.value',
      'recoveredAt.value',
      'transactionsAffected.value',
      'clientsAffectedPercent.value',
      'transactionsAffectedPercent.value',
      'transactionsValue.value',
      'serviceDowntime.value',
      'incidentTypes.value.0',
    ]) {
      expect(errors).toContain(key);
    }
    expect(errors).toMatch(/at most 1 decimal place/);
    expect(errors).toMatch(/DD:HH:MM/);
  });

  it('same status rules as the initial notification', () => {
    const d = agentDraft();
    d.transactionsValue = { value: 1_000_000, evidenceIds: [], status: 'verified' };
    d.otherAuthoritiesReported = { value: null, evidenceIds: ['E9'], status: 'unknown' };
    d.incidentTypes = { value: ['System failure'], evidenceIds: ['E3'], status: 'inferred' };
    const errors = errorsOf(validateReportDraft(d, ctx()));
    expect(errors).toContain('3.11 transactionsValue: status "verified" must cite at least one evidence id');
    expect(errors).toContain('3.31 otherAuthoritiesReported.evidenceIds: "E9" is not in the evidence registry');
    expect(errors).toContain('3.31 otherAuthoritiesReported: status "unknown" requires an empty evidenceIds list');
    expect(errors).toContain('3.23 incidentTypes: cannot be inferred without a note');
  });

  it('recovery before occurrence is refused', () => {
    const d = agentDraft();
    d.recoveredAt = { value: '2026-12-10T09:00:00Z', evidenceIds: ['E2'], status: 'verified' };
    expect(errorsOf(validateReportDraft(d, ctx()))).toContain('3.3 recoveredAt: 3.3 (recovery) is before 3.2 (occurrence)');
  });

  it('every unknown field is listed in missingInformation with its Annex I number', () => {
    const body = bodyOf(validateReportDraft(agentDraft(), ctx()));
    // 3.20 is not applicable (no data-losses criterion): not counted, not listed
    expect(statusCounts(body)).toEqual({ verified: 9, inferred: 2, unknown: 5 });
    expect(body.dataLosses.status).toBe('not-applicable');
    expect(body.missingInformation).toContain('Value of affected transactions (Annex I 3.11): not supported by collected evidence');
    expect(body.missingInformation).toHaveLength(5);
  });
});

describe('backend fields override the model output', () => {
  it('3.1 from the initial submission record, verified, whatever the agent sent', () => {
    const d = agentDraft();
    d.competentAuthorityReference = { value: 'MADE-UP-1', evidenceIds: ['E1'], status: 'verified' };
    const body = bodyOf(validateReportDraft(d, ctx()));
    expect(body.competentAuthorityReference).toEqual({
      value: 'BaFin-2026-0042',
      evidenceIds: ['submission:v2'],
      status: 'verified',
      note: 'From the submission record of initial notification v2 (submission hash cccccccccccc…)',
    });
  });

  it('3.15 = 3.3 - 3.2 when both are verified, replacing the agent value', () => {
    const d = agentDraft();
    d.duration = { value: '99:23:59', evidenceIds: ['E4'], status: 'verified' };
    const body = bodyOf(validateReportDraft(d, ctx()));
    expect(body.duration).toMatchObject({ value: '00:01:38', evidenceIds: ['E1', 'E2'], status: 'verified' });
  });

  it('3.15 is unknown unless both times are verified', () => {
    const d = agentDraft();
    d.recoveredAt = { value: '2026-12-10T10:50:00Z', evidenceIds: ['E2'], status: 'inferred', note: 'Date from the comment.' };
    d.duration = { value: '00:01:38', evidenceIds: ['E2'], status: 'verified' };
    const body = bodyOf(validateReportDraft(d, ctx()));
    expect(body.duration).toEqual({
      value: null,
      evidenceIds: [],
      status: 'unknown',
      note: 'Computed by the backend only when 3.2 and 3.3 are both verified',
    });
    expect(body.missingInformation.some((m) => m.includes('Annex I 3.15'))).toBe(true);
  });

  it('computeDuration and DD:HH:MM', () => {
    const v = (value: string, id: string) => ({ value, evidenceIds: [id], status: 'verified' as const });
    expect(computeDuration(v('2026-12-10T09:12:00Z', 'E1'), v('2026-12-12T11:00:00Z', 'E2')).value).toBe('02:01:48');
    expect(computeDuration(v('2026-12-10T09:12:00Z', 'E1'), v('2026-12-10T09:00:00Z', 'E2')).status).toBe('unknown');
    expect(formatDdHhMm(0)).toBe('00:00:00');
    expect(formatDdHhMm(100 * 86_400_000 + 59_999)).toBe('100:00:00');
  });
});

describe('kind routing and preconditions', () => {
  it('needs the initial notification to be submitted first', () => {
    expect(errorsOf(validateReportDraft(agentDraft(), ctx(null)))).toEqual([`kind: ${INITIAL_NOT_SUBMITTED_MESSAGE}`]);
  });

  it('the kind input and the report kind must agree; the input kind decides when the report has none', () => {
    expect(errorsOf(validateReportDraft(agentDraft(), ctx(), 'initial'))[0]).toMatch(/does not match/);
    expect(errorsOf(validateReportDraft(agentDraft(), ctx(), 'final'))[0]).toMatch(/must be "initial" or "intermediate"/);
    const { kind: _k, ...withoutKind } = agentDraft();
    expect(bodyOf(validateReportDraft(withoutKind, ctx(), 'intermediate')).kind).toBe('intermediate');
  });
});

describe('generateIntermediateSkeleton', () => {
  it('3.1 from the submission, 3.20 not applicable, everything else unknown, valid by the same rules', () => {
    const skeleton = generateIntermediateSkeleton(initialSubmission, ['clients-transactions', 'geographical-spread', 'critical-services']);
    expect(skeleton.competentAuthorityReference.value).toBe('BaFin-2026-0042');
    expect(skeleton.dataLosses.status).toBe('not-applicable');
    expect(statusCounts(skeleton)).toEqual({ verified: 1, inferred: 0, unknown: 15 });
    expect(skeleton.missingInformation).toHaveLength(15);
    const r = validateReportDraft(skeleton, ctx());
    expect(bodyOf(r)).toEqual(skeleton);
  });
});

describe('dora-report-skill references (intermediate)', () => {
  const dir = join(__dirname, '..', '..', 'skills', 'dora-report-skill', 'references');

  it('intermediate-schema.json matches the zod schema', () => {
    expect(JSON.parse(readFileSync(join(dir, 'intermediate-schema.json'), 'utf8'))).toEqual(intermediateJsonSchema());
  });

  it('example-intermediate-report.json validates against a registry with E1-E4', () => {
    const example = readFileSync(join(dir, 'example-intermediate-report.json'), 'utf8');
    const body = bodyOf(validateReportDraft(example, ctx()));
    expect(statusCounts(body)).toEqual({ verified: 7, inferred: 2, unknown: 7 });
    expect(body.duration.value).toBe('00:01:45');
    // the example's 3.20 entry is dropped from missingInformation: 3.20 is not applicable here
    expect(body.missingInformation.some((m) => m.includes('3.20'))).toBe(false);
  });
});

describe('README mapping table', () => {
  it('lists every Annex I 3.x field with its official name, type and MVP status', () => {
    const readme = readFileSync(join(__dirname, '..', '..', 'README.md'), 'utf8');
    for (const e of INTERMEDIATE_ANNEX) {
      const impl = e.key ? `\`${e.key}\`` : 'Not assessed (outside MVP scope)';
      expect(readme).toContain(`| ${e.annex} | ${e.label} | ${e.type} | ${impl}`);
    }
  });
});

describe('fact-only fields in the intermediate report', () => {
  it('3.31 "None" inferred from missing evidence is rejected (rehearsal finding)', () => {
    const d = agentDraft();
    d.otherAuthoritiesReported = { value: ['None'], evidenceIds: ['E1'], status: 'inferred', note: 'No evidence of reporting to other authorities.' };
    expect(errorsOf(validateReportDraft(d, ctx()))).toEqual(['3.31 otherAuthoritiesReported: is fact-only: it cannot be inferred']);
  });

  it('3.31 verified with a note that reads as an inference is rejected', () => {
    const d = agentDraft();
    d.otherAuthoritiesReported = { value: ['None'], evidenceIds: ['E1'], status: 'verified', note: 'Not mentioned in the evidence.' };
    expect(errorsOf(validateReportDraft(d, ctx()))[0]).toMatch(/^3\.31 otherAuthoritiesReported\.note: is fact-only/);
  });

  it('3.18, 3.20 and 3.34 cannot be inferred either', () => {
    // 3.20 with a data-losses classification (it is not applicable otherwise)
    const withDataLosses = () => ({
      ...ctx(),
      regulatoryCase: { ...ctx().regulatoryCase, classification: { ...ctx().regulatoryCase.classification!, criteria: ['data-losses' as const, 'geographical-spread' as const] } },
    });
    for (const [key, value] of [['memberStateImpactTypes', ['clients']], ['dataLosses', ['availability']], ['temporaryActionsDescription', 'Rollback']] as const) {
      const d = agentDraft();
      (d as Record<string, unknown>)[key] = { value, evidenceIds: ['E1'], status: 'inferred', note: 'From E1.' };
      expect(errorsOf(validateReportDraft(d, withDataLosses()))).toEqual([expect.stringMatching(new RegExp(`^3\\.\\d+ ${key}: is fact-only`))]);
    }
  });
});

describe('quantity fields (rehearsal: 48,000 transactions reported as 3.4 clients)', () => {
  // E1 states transfers only; E4 states both clients and transactions.
  const evidenceText = new Map([
    ['E1', 'Incident NBOPS-20\nAbout 48,000 SEPA Instant transfers were rejected between 09:12 and 10:50.'],
    ['E2', 'Rollback done'],
    ['E3', 'Pool exhausted'],
    ['E4', 'Impact summary\n48,000 customers and 48,000 transactions were affected.'],
  ]);
  const withText = () => ({ ...ctx(), evidenceText });

  it('3.4 inferred is rejected (numbers are fact-only)', () => {
    const d = agentDraft();
    d.clientsAffected = { value: 48000, evidenceIds: ['E1'], status: 'inferred', note: 'Each rejected transfer is one client.' };
    expect(errorsOf(validateReportDraft(d, ctx()))).toEqual(['3.4 clientsAffected: is fact-only: it cannot be inferred']);
  });

  it('3.4 with the same value and evidence as 3.9, when the evidence only states transactions, is rejected', () => {
    const d = agentDraft();
    d.clientsAffected = { value: 48000, evidenceIds: ['E1'], status: 'verified' };
    const r = validateReportDraft(d, withText());
    if (r.ok) throw new Error('expected SCHEMA_INVALID');
    expect(r.fieldErrors).toEqual([
      {
        field: '3.4 clientsAffected',
        problem:
          'has the same value as 3.9 transactionsAffected (48000) from the same evidence (E1), which mentions transactions but not clients',
        fix: '3.4 counts clients, not transactions; the evidence only states transactions. Use status "unknown" with value null and evidenceIds [] for 3.4, and say in missingInformation whom to ask.',
      },
    ]);
  });

  it('3.9 verified alone passes; the same number for clients passes when the evidence states clients too', () => {
    expect(validateReportDraft(agentDraft(), withText()).ok).toBe(true);
    const d = agentDraft();
    d.clientsAffected = { value: 48000, evidenceIds: ['E4'], status: 'verified' };
    d.transactionsAffected = { value: 48000, evidenceIds: ['E4'], status: 'verified' };
    expect(validateReportDraft(d, withText()).ok).toBe(true);
  });

  it('durations are shown as "1 h 38 min (00:01:38)"; the JSON keeps DD:HH:MM', () => {
    expect(durationText('00:01:38')).toBe('1 h 38 min (00:01:38)');
    expect(durationText('00:00:45')).toBe('45 min (00:00:45)');
    expect(durationText('02:03:00')).toBe('2 d 3 h (02:03:00)');
    expect(durationText('00:00:00')).toBe('0 min (00:00:00)');
    expect(durationText('n/a')).toBe('n/a');
    expect(bodyOf(validateReportDraft(agentDraft(), ctx())).serviceDowntime.value).toBe('00:01:38');
  });
});

describe('prompt and skill rules for numbers', () => {
  const root = join(__dirname, '..', '..');
  const prompt = readFileSync(join(root, 'rovo', 'prompts', 'dora-reporting-officer.txt'), 'utf8').replace(/\s+/g, ' ');
  const skill = readFileSync(join(root, 'skills', 'dora-report-skill', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  const RULE =
    'Each numeric field counts a specific thing (clients, transactions, counterparts, amount). Never reuse a number from one field in another unless the evidence explicitly states it for that thing. Clients ≠ transactions.';

  it('both state the numeric field rule verbatim', () => {
    expect(prompt).toContain(RULE);
    expect(skill).toContain(RULE);
  });

  it('the prompt sends 3.31 questions to the Regulatory Reporting Lead and lists the numbers as fact-only', () => {
    expect(prompt).toMatch(/3\.31 reporting to other authorities \.+ Regulatory Reporting Lead/);
    expect(prompt).toContain('3.4 (clients), 3.5 (% of clients), 3.9 (transactions), 3.10 (% of transactions), 3.11 (value of transactions)');
  });
});

describe('threshold fields of a classification criterion (rehearsal: 3.20 filled without a data-losses criterion)', () => {
  // ctx(): classified on clients/transactions, geographical spread and critical services (no data losses)
  const withCriteria = (criteria: Array<'clients-transactions' | 'geographical-spread' | 'critical-services' | 'data-losses'>) => {
    const c = ctx();
    return { ...c, regulatoryCase: { ...c.regulatoryCase, classification: { ...c.regulatoryCase.classification!, criteria } } };
  };

  it('3.20 with a value is rejected when the data-losses criterion was not met', () => {
    const d = agentDraft();
    d.dataLosses = { value: ['availability'], evidenceIds: ['E1'], status: 'verified' };
    const r = validateReportDraft(d, ctx());
    if (r.ok) throw new Error('expected SCHEMA_INVALID');
    expect(r.fieldErrors).toEqual([
      {
        field: '3.20 dataLosses',
        problem: 'is not applicable: the ‘Data losses’ criterion was not met',
        fix: "3.20 applies only when the 'Data losses' criterion was met; this case was classified on: Clients, financial counterparts and transactions affected, Geographical spread, Critical services affected. Leave 3.20 empty (not applicable).",
      },
    ]);
  });

  it('left out (or empty), 3.20 is set to not-applicable by the backend', () => {
    const d = agentDraft();
    delete d.dataLosses;
    const body = bodyOf(validateReportDraft(d, ctx()));
    expect(body.dataLosses).toEqual({
      value: null,
      evidenceIds: [],
      status: 'not-applicable',
      note: 'The ‘Data losses’ classification criterion was not met',
    });
    // an empty field sent by the agent is overwritten the same way
    expect(bodyOf(validateReportDraft(agentDraft(), ctx())).dataLosses.status).toBe('not-applicable');
  });

  it('with the data-losses criterion, 3.20 can be filled, and is required', () => {
    const d = agentDraft();
    d.dataLosses = { value: ['availability'], evidenceIds: ['E1'], status: 'verified' };
    const all = withCriteria(['clients-transactions', 'geographical-spread', 'critical-services', 'data-losses']);
    expect(bodyOf(validateReportDraft(d, all)).dataLosses).toEqual({ value: ['availability'], evidenceIds: ['E1'], status: 'verified' });
    delete d.dataLosses;
    expect(errorsOf(validateReportDraft(d, all))).toEqual(['3.20 dataLosses: is missing']);
  });

  it('3.18 and 3.19 follow the geographical-spread criterion', () => {
    const body = bodyOf(validateReportDraft({ ...agentDraft(), memberStateImpactTypes: undefined, memberStateImpactDescription: undefined }, withCriteria(['critical-services'])));
    expect([body.memberStateImpactTypes.status, body.memberStateImpactDescription.status]).toEqual(['not-applicable', 'not-applicable']);
    expect(errorsOf(validateReportDraft(agentDraft(), withCriteria(['critical-services'])))).toEqual([
      '3.18 memberStateImpactTypes: is not applicable: the ‘Geographical spread’ criterion was not met',
      '3.19 memberStateImpactDescription: is not applicable: the ‘Geographical spread’ criterion was not met',
    ]);
  });

  it('not-applicable fields are not counted as unknown (approval acknowledgement) nor listed as missing', () => {
    const d = agentDraft();
    d.missingInformation = ['Data losses (Annex I 3.20): ask the information security officer.'];
    const body = bodyOf(validateReportDraft(d, ctx()));
    const counts = statusCounts(body);
    expect(counts).toEqual({ verified: 9, inferred: 2, unknown: 5 });
    expect(Object.keys(counts)).not.toContain('not-applicable');
    expect(body.missingInformation.some((m) => m.includes('3.20'))).toBe(false);
  });

  it('the agent cannot mark an applicable field not-applicable', () => {
    const d = agentDraft();
    d.otherAuthoritiesReported = { value: null, evidenceIds: [], status: 'not-applicable' };
    expect(errorsOf(validateReportDraft(d, ctx()))).toEqual([
      '3.31 otherAuthoritiesReported: status "not-applicable" is only for threshold fields whose classification criterion was not met',
    ]);
  });
});
