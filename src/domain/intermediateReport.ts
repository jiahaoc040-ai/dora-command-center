/**
 * DORA intermediate report (Annex I 3.x of Commission Implementing Regulation
 * (EU) 2025/302): schema of the MVP fields, backend-set fields, validation and
 * the no-Rovo skeleton. Field types and choice values follow Annex II.
 */
import { z } from 'zod';
import {
  DATA_LOSS_TYPES,
  INCIDENT_TYPES,
  INTERMEDIATE_BACKEND_FIELD_KEYS,
  INTERMEDIATE_FIELDS,
  notApplicableFields,
  type IntermediateFieldKey,
  MEMBER_STATE_IMPACT_TYPES,
  OTHER_AUTHORITIES,
  type IntermediateReport,
  type ReportField,
} from './reportFields';
import { completeMissingInformation, factOnlyErrors, type FieldError, fieldRuleErrors, fieldSchema, invalid, unknownField, zodErrors, type ValidationResult } from './reportRules';
import type { Submission } from './submission';
import { MAJOR_CRITERIA } from './regulatoryCase';

/** Fields the backend always sets; agent values are discarded. */
export const INTERMEDIATE_BACKEND_FIELDS = INTERMEDIATE_BACKEND_FIELD_KEYS;

// ---------------------------------------------------------------------------
// Annex II field types
// ---------------------------------------------------------------------------

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;
/** ISO 8601 UTC (Annex II: YYYY-MM-DDThh:mm:ss). */
const isoUtc = z
  .string()
  .regex(ISO_UTC, 'must be an ISO 8601 UTC timestamp, e.g. 2026-12-10T09:12:00Z')
  .refine((s) => !Number.isNaN(Date.parse(s)), 'is not a valid date');
/** Numerical integer. */
const count = z.number().int().nonnegative();
/** Percentage: 0-100, at most 1 decimal place (e.g. 2.4 for 2,4 %). */
const percent = z
  .number()
  .min(0)
  .max(100)
  .refine((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-9, 'at most 1 decimal place');
/** Monetary: a positive amount in units, in the reporting currency. */
const money = z.number().nonnegative();
const DD_HH_MM = /^\d{2,}:([01]\d|2[0-3]):[0-5]\d$/;
/** DD:HH:MM. */
const ddhhmm = z.string().regex(DD_HH_MM, 'must be DD:HH:MM, e.g. 00:01:38');
const choice = <T extends readonly [string, ...string[]]>(values: T) => z.array(z.enum(values));

export const IntermediateReportSchema = z.object({
  kind: z.literal('intermediate'),
  competentAuthorityReference: fieldSchema(z.string()),
  occurredAt: fieldSchema(isoUtc),
  recoveredAt: fieldSchema(isoUtc),
  clientsAffected: fieldSchema(count),
  clientsAffectedPercent: fieldSchema(percent),
  transactionsAffected: fieldSchema(count),
  transactionsAffectedPercent: fieldSchema(percent),
  transactionsValue: fieldSchema(money),
  duration: fieldSchema(ddhhmm),
  serviceDowntime: fieldSchema(ddhhmm),
  memberStateImpactTypes: fieldSchema(choice(MEMBER_STATE_IMPACT_TYPES)),
  memberStateImpactDescription: fieldSchema(z.string()),
  dataLosses: fieldSchema(choice(DATA_LOSS_TYPES)),
  criticalServicesAffected: fieldSchema(z.string()),
  incidentTypes: fieldSchema(choice(INCIDENT_TYPES)),
  otherAuthoritiesReported: fieldSchema(choice(OTHER_AUTHORITIES)),
  temporaryActionsDescription: fieldSchema(z.string()),
  missingInformation: z.array(z.string()),
});

/**
 * What the agent may send: the backend fields (3.1, 3.15) are optional and may
 * hold anything (filled in or overwritten). The criterion-dependent fields
 * (3.18, 3.19, 3.20) are optional here; whether they are required depends on
 * the case's classification criteria (criterionErrors).
 */
const AgentIntermediateSchema = IntermediateReportSchema.extend({
  competentAuthorityReference: z.unknown().optional(),
  duration: z.unknown().optional(),
  memberStateImpactTypes: IntermediateReportSchema.shape.memberStateImpactTypes.optional(),
  memberStateImpactDescription: IntermediateReportSchema.shape.memberStateImpactDescription.optional(),
  dataLosses: IntermediateReportSchema.shape.dataLosses.optional(),
  missingInformation: z.array(z.string()).default([]),
});

// ---------------------------------------------------------------------------
// Backend fields
// ---------------------------------------------------------------------------

/** "DD:HH:MM" for a non-negative duration, rounded down to the minute. */
export function formatDdHhMm(ms: number): string {
  const totalMin = Math.floor(ms / 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(totalMin / 1440))}:${pad(Math.floor((totalMin % 1440) / 60))}:${pad(totalMin % 60)}`;
}

/** Evidence "id" of a submission record (not in the evidence registry). */
export const submissionEvidenceId = (s: Pick<Submission, 'versionId'>): string => `submission:${s.versionId}`;

/** 3.1: the reference the competent authority gave the initial notification, from its submission record. */
export function referenceFromSubmission(initial: Submission): ReportField {
  return {
    value: initial.regulatorReference,
    evidenceIds: [submissionEvidenceId(initial)],
    status: 'verified',
    note: `From the submission record of initial notification ${initial.versionId} (submission hash ${initial.submissionHash.slice(0, 12)}…)`,
  };
}

/**
 * 3.15 = 3.3 - 3.2 when both are verified (the recovery time is used as the
 * end of the incident); otherwise unknown.
 */
export function computeDuration(occurredAt: ReportField, recoveredAt: ReportField): ReportField {
  if (occurredAt.status !== 'verified' || recoveredAt.status !== 'verified' || !occurredAt.value || !recoveredAt.value) {
    return unknownField('Computed by the backend only when 3.2 and 3.3 are both verified');
  }
  const ms = Date.parse(recoveredAt.value) - Date.parse(occurredAt.value);
  if (!Number.isFinite(ms) || ms < 0) return unknownField('3.3 is before 3.2, so the duration cannot be computed');
  return {
    value: formatDdHhMm(ms),
    evidenceIds: [...new Set([...occurredAt.evidenceIds, ...recoveredAt.evidenceIds])],
    status: 'verified',
    note: 'Computed by the backend: 3.3 − 3.2 (recovery time used as the end of the incident)',
  };
}

/** Applies the backend fields to a body (agent values discarded). */
export function withIntermediateBackendFields(body: IntermediateReport, initial: Submission): IntermediateReport {
  return {
    ...body,
    competentAuthorityReference: referenceFromSubmission(initial),
    duration: computeDuration(body.occurredAt, body.recoveredAt),
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface IntermediateContext {
  /** Ids in the case's evidence registry (E1, E2...). */
  evidenceIds: ReadonlySet<string>;
  /** Evidence id -> title and excerpt, for the quantity reuse check (skipped without it). */
  evidenceText?: ReadonlyMap<string, string>;
  /** The case's classification criteria (ids); threshold fields of other criteria are not applicable. */
  criteria: ReadonlyArray<string>;
  /** The first submission of the initial notification; required. */
  initialSubmission: Submission | null;
}

export const INITIAL_NOT_SUBMITTED_MESSAGE =
  'The intermediate report can only be drafted after the initial notification has been submitted to the regulator.';

/**
 * Same rules as the initial notification (schema, evidence ids, status rules,
 * missingInformation), plus: 3.3 not before 3.2; 3.1 and 3.15 set by the backend.
 */
export function validateIntermediateDraft(parsedJson: unknown, ctx: IntermediateContext): ValidationResult<IntermediateReport> {
  if (!ctx.initialSubmission) {
    return invalid([{ field: 'kind', problem: INITIAL_NOT_SUBMITTED_MESSAGE, fix: 'Draft the initial notification instead (nextReport).' }]);
  }
  const parsed = AgentIntermediateSchema.safeParse(parsedJson);
  if (!parsed.success) return invalid(zodErrors(parsed.error, 'intermediate'));

  const sent = parsed.data as unknown as Partial<IntermediateReport>;
  const criterionFieldErrors = criterionErrors(sent, ctx.criteria);
  // A required threshold field that is missing cannot be checked further.
  if (criterionFieldErrors.some((e) => e.problem === 'is missing')) return invalid(criterionFieldErrors);
  const body = withIntermediateBackendFields(withNotApplicable(sent as IntermediateReport, ctx.criteria), ctx.initialSubmission);
  const errors = [
    ...criterionFieldErrors,...fieldRuleErrors(
      body,
      [...INTERMEDIATE_BACKEND_FIELDS, ...notApplicableFields('intermediate', ctx.criteria).map((f) => f.key)],
      ctx.evidenceIds,
    ), ...factOnlyErrors(body)];
  const { occurredAt, recoveredAt } = body;
  if (occurredAt.value && recoveredAt.value && Date.parse(recoveredAt.value) < Date.parse(occurredAt.value)) {
    errors.push({
      field: '3.3 recoveredAt',
      problem: '3.3 (recovery) is before 3.2 (occurrence)',
      fix: 'Check 3.2 and 3.3 against the cited evidence; if either is not stated, use status "unknown" with value null and evidenceIds [].',
    });
  }
  errors.push(...quantityReuseErrors(body, ctx.evidenceText));
  if (errors.length) return invalid(errors);
  return { ok: true, body: { ...body, missingInformation: completeMissingInformation(body) } };
}

// ---------------------------------------------------------------------------
// Criterion-dependent fields (Annex II "Yes, if '…' criterion is met")
// ---------------------------------------------------------------------------

const criterionLabel = (id: string): string => MAJOR_CRITERIA.find((c) => c.id === id)?.label ?? id;

const criteriaText = (criteria: ReadonlyArray<string>): string =>
  criteria.length ? criteria.map(criterionLabel).join(', ') : 'no criteria';

/** The empty field the backend stores for a threshold field whose criterion was not met. */
export const notApplicableField = (criterion: string): ReportField => ({
  value: null,
  evidenceIds: [],
  status: 'not-applicable',
  note: `The ‘${criterionLabel(criterion)}’ classification criterion was not met`,
});

/**
 * Threshold fields: when their criterion is not among the case's criteria they
 * must be left out (or empty); when it is, they are required like any field.
 */
export function criterionErrors(sent: Partial<IntermediateReport>, criteria: ReadonlyArray<string>): FieldError[] {
  const errors: FieldError[] = [];
  for (const f of INTERMEDIATE_FIELDS) {
    if (!f.criterion) continue;
    const field = (sent as Record<string, ReportField<unknown> | undefined>)[f.key];
    const met = criteria.includes(f.criterion);
    if (!met && field && field.value !== null && field.value !== undefined) {
      errors.push({
        field: `${f.annex} ${f.key}`,
        problem: `is not applicable: the ‘${criterionLabel(f.criterion)}’ criterion was not met`,
        fix: `${f.annex} applies only when the '${criterionLabel(f.criterion)}' criterion was met; this case was classified on: ${criteriaText(criteria)}. Leave ${f.annex} empty (not applicable).`,
      });
    }
    if (met && !field) {
      errors.push({
        field: `${f.annex} ${f.key}`,
        problem: 'is missing',
        fix: `The ‘${criterionLabel(f.criterion)}’ criterion was met, so ${f.annex} is required. Add the field as { "value", "evidenceIds", "status" }; if the evidence does not support a value, use status "unknown" with value null and evidenceIds [].`,
      });
    }
  }
  return errors;
}

/** Sets the threshold fields of criteria the case was not classified on to not-applicable. */
export function withNotApplicable(body: IntermediateReport, criteria: ReadonlyArray<string>): IntermediateReport {
  const out = { ...body } as unknown as Record<string, ReportField<unknown>>;
  for (const f of INTERMEDIATE_FIELDS) {
    if (f.criterion && !criteria.includes(f.criterion)) out[f.key] = notApplicableField(f.criterion);
  }
  return out as unknown as IntermediateReport;
}

// ---------------------------------------------------------------------------
// Quantity reuse (second line of defence)
// ---------------------------------------------------------------------------

/** What each quantity field counts, and the words evidence uses for it. */
const QUANTITIES: ReadonlyArray<{ key: IntermediateFieldKey; annex: string; thing: string; words: RegExp }> = [
  { key: 'clientsAffected', annex: '3.4', thing: 'clients', words: /\b(clients?|customers?|cardholders?|account holders?|users?)\b/i },
  { key: 'clientsAffectedPercent', annex: '3.5', thing: 'clients', words: /\b(clients?|customers?|cardholders?|account holders?|users?)\b/i },
  { key: 'transactionsAffected', annex: '3.9', thing: 'transactions', words: /\b(transactions?|transfers?|payments?)\b/i },
  { key: 'transactionsAffectedPercent', annex: '3.10', thing: 'transactions', words: /\b(transactions?|transfers?|payments?)\b/i },
  { key: 'transactionsValue', annex: '3.11', thing: 'an amount', words: /(€|\$|£|\b(EUR|USD|GBP|amount|value|worth)\b)/i },
];

/**
 * A quantity field with the same value as another quantity field, citing the
 * same evidence, where that evidence names only the other field's thing (e.g.
 * 48,000 as both 3.4 clients and 3.9 transactions, from a comment that only
 * says "transfers"): the number was reused for the wrong thing.
 */
export function quantityReuseErrors(body: IntermediateReport, evidenceText?: ReadonlyMap<string, string>): FieldError[] {
  if (!evidenceText) return [];
  const errors: FieldError[] = [];
  for (const a of QUANTITIES) {
    for (const b of QUANTITIES) {
      if (a.thing === b.thing) continue;
      const fa = body[a.key];
      const fb = body[b.key];
      if (fa.value === null || fa.value !== fb.value) continue;
      const shared = fa.evidenceIds.filter((id) => fb.evidenceIds.includes(id));
      if (shared.length === 0) continue;
      const text = shared.map((id) => evidenceText.get(id) ?? '').join('\n');
      if (b.words.test(text) && !a.words.test(text)) {
        errors.push({
          field: `${a.annex} ${a.key}`,
          problem: `has the same value as ${b.annex} ${b.key} (${String(fa.value)}) from the same evidence (${shared.join(', ')}), which mentions ${b.thing} but not ${a.thing}`,
          fix: `${a.annex} counts ${a.thing}, not ${b.thing}; the evidence only states ${b.thing}. Use status "unknown" with value null and evidenceIds [] for ${a.annex}, and say in missingInformation whom to ask.`,
        });
      }
    }
  }
  return errors;
}

/** JSON Schema for the skill's references/intermediate-schema.json (kept in sync by a unit test). */
export const intermediateJsonSchema = (): unknown =>
  z.toJSONSchema(
    IntermediateReportSchema.partial({
      competentAuthorityReference: true,
      duration: true,
      // required only when their classification criterion was met
      memberStateImpactTypes: true,
      memberStateImpactDescription: true,
      dataLosses: true,
    }),
  );

// ---------------------------------------------------------------------------
// Skeleton (no Rovo)
// ---------------------------------------------------------------------------

/**
 * 3.1 from the submission record; threshold fields of criteria not met are not
 * applicable; every other field unknown (3.15 too, as 3.2 and 3.3 are unknown).
 */
export function generateIntermediateSkeleton(initial: Submission, criteria: ReadonlyArray<string>): IntermediateReport {
  const body: IntermediateReport = {
    kind: 'intermediate',
    competentAuthorityReference: unknownField(),
    occurredAt: unknownField(),
    recoveredAt: unknownField(),
    clientsAffected: unknownField(),
    clientsAffectedPercent: unknownField(),
    transactionsAffected: unknownField(),
    transactionsAffectedPercent: unknownField(),
    transactionsValue: unknownField(),
    duration: unknownField(),
    serviceDowntime: unknownField(),
    memberStateImpactTypes: unknownField(),
    memberStateImpactDescription: unknownField(),
    dataLosses: unknownField(),
    criticalServicesAffected: unknownField(),
    incidentTypes: unknownField(),
    otherAuthoritiesReported: unknownField(),
    temporaryActionsDescription: unknownField(),
    missingInformation: [],
  };
  const withBackend = withIntermediateBackendFields(withNotApplicable(body, criteria), initial);
  return { ...withBackend, missingInformation: completeMissingInformation(withBackend) };
}
