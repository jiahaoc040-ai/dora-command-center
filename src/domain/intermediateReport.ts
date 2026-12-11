/**
 * DORA intermediate report (Annex I 3.x of Commission Implementing Regulation
 * (EU) 2025/302): schema of the MVP fields, backend-set fields, validation and
 * the no-Rovo skeleton. Field types and choice values follow Annex II.
 */
import { z } from 'zod';
import {
  DATA_LOSS_TYPES,
  INCIDENT_TYPES,
  MEMBER_STATE_IMPACT_TYPES,
  OTHER_AUTHORITIES,
  type IntermediateFieldKey,
  type IntermediateReport,
  type ReportField,
} from './reportFields';
import { completeMissingInformation, fieldRuleErrors, fieldSchema, invalid, unknownField, zodErrors, type ValidationResult } from './reportRules';
import type { Submission } from './submission';

/** Fields the backend always sets; agent values are discarded. */
export const INTERMEDIATE_BACKEND_FIELDS = ['competentAuthorityReference', 'duration'] as const satisfies ReadonlyArray<IntermediateFieldKey>;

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

/** What the agent may send: the backend fields (3.1, 3.15) are optional and may hold anything (filled in or overwritten). */
const AgentIntermediateSchema = IntermediateReportSchema.extend({
  competentAuthorityReference: z.unknown().optional(),
  duration: z.unknown().optional(),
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

  const body = withIntermediateBackendFields(parsed.data as unknown as IntermediateReport, ctx.initialSubmission);
  const errors = fieldRuleErrors(body, INTERMEDIATE_BACKEND_FIELDS, ctx.evidenceIds);
  const { occurredAt, recoveredAt } = body;
  if (occurredAt.value && recoveredAt.value && Date.parse(recoveredAt.value) < Date.parse(occurredAt.value)) {
    errors.push({
      field: '3.3 recoveredAt',
      problem: '3.3 (recovery) is before 3.2 (occurrence)',
      fix: 'Check 3.2 and 3.3 against the cited evidence; if either is not stated, use status "unknown" with value null and evidenceIds [].',
    });
  }
  if (errors.length) return invalid(errors);
  return { ok: true, body: { ...body, missingInformation: completeMissingInformation(body) } };
}

/** JSON Schema for the skill's references/intermediate-schema.json (kept in sync by a unit test). */
export const intermediateJsonSchema = (): unknown =>
  z.toJSONSchema(IntermediateReportSchema.partial({ competentAuthorityReference: true, duration: true }));

// ---------------------------------------------------------------------------
// Skeleton (no Rovo)
// ---------------------------------------------------------------------------

/** 3.1 from the submission record; every other field unknown (3.15 too, as 3.2 and 3.3 are unknown). */
export function generateIntermediateSkeleton(initial: Submission): IntermediateReport {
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
  const withBackend = withIntermediateBackendFields(body, initial);
  return { ...withBackend, missingInformation: completeMissingInformation(withBackend) };
}
