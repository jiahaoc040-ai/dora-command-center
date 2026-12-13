/**
 * DORA report drafts: schema, validation, backend overrides and the no-Rovo
 * skeleton generator for the initial notification, and the entry points that
 * route a draft to its kind (intermediate: intermediateReport.ts). Pure (zod
 * only), shared by the Rovo action save-report-draft and the panel's
 * "Generate skeleton" resolver, so both paths store exactly the same shape.
 *
 * Field numbers and names follow Annex I of Commission Implementing
 * Regulation (EU) 2025/302 (docs/its-2025-302.pdf).
 */
import { z } from 'zod';
import type { RegulatoryCase } from './regulatoryCase';
import type { Submission } from './submission';
import { validateIntermediateDraft } from './intermediateReport';
import {
  completeMissingInformation,
  criterionErrors,
  factOnlyErrors,
  fieldRuleErrors,
  fieldSchema,
  invalid,
  unknownField,
  withNotApplicable,
  zodErrors,
  type FieldError,
  type ValidationResult,
} from './reportRules';

export {
  REPORT_FIELDS,
  REPORT_KIND_LABEL,
  requesterOf,
  statusCounts,
  type DraftedBy,
  type FieldStatus,
  type IntermediateReport,
  type ReportBody,
  type ReportKind,
  type ReportReview,
  type ReportStatus,
  type InitialNotification,
  type ReportField,
 
  type ReportVersion,
} from './reportFields';
export { completeMissingInformation, fieldErrorText, type FieldError, type ValidationResult } from './reportRules';
import { DISCOVERY_CHOICES, INITIAL_BACKEND_FIELDS, notApplicableFields, type DraftedBy, type InitialNotification, type ReportBody, type ReportKind, type ReportVersion } from './reportFields';
import { ISO_3166_ALPHA2 } from './iso3166';

/** Fields the backend always sets from the regulatory case; agent values are discarded. */
export const BACKEND_FIELDS = INITIAL_BACKEND_FIELDS;

// ---------------------------------------------------------------------------
// zod schema
// ---------------------------------------------------------------------------

const stringField = fieldSchema(z.string());
const stringListField = fieldSchema(z.array(z.string()));

/** 2.6: ISO 3166-1 alpha-2 codes of the affected countries (Annex II). */
const countryCodesField = fieldSchema(
  z.array(z.enum(ISO_3166_ALPHA2, { error: 'must be an ISO 3166-1 alpha-2 country code in upper case, e.g. "DE"' })),
);
/** 2.7: one Annex II choice; "other" comes with otherSpecification. */
const discoveryField = fieldSchema(z.enum(DISCOVERY_CHOICES)).extend({ otherSpecification: z.string().optional() });
const booleanField = fieldSchema(z.boolean());

export const InitialNotificationSchema = z.object({
  kind: z.literal('initial'),
  incidentReferenceCode: stringField,
  detectedAt: stringField,
  classifiedMajorAt: stringField,
  description: stringField,
  classificationCriteria: stringListField,
  geographicalSpread: countryCodesField,
  discovery: discoveryField,
  originatesFromThirdParty: booleanField,
  bcpActivated: booleanField,
  otherInformation: stringField,
  missingInformation: z.array(z.string()),
});

/**
 * What the agent may send: the backend-set fields (2.1, 2.2, 2.3, 2.5) are
 * optional and may hold anything; the backend fills them in or overwrites them.
 * 2.6 is optional here: required only when 'Geographical spread' was met (criterionErrors).
 */
const AgentDraftSchema = InitialNotificationSchema.extend({
  incidentReferenceCode: z.unknown().optional(),
  detectedAt: z.unknown().optional(),
  classifiedMajorAt: z.unknown().optional(),
  classificationCriteria: z.unknown().optional(),
  geographicalSpread: countryCodesField.optional(),
  missingInformation: z.array(z.string()).default([]),
});

/**
 * JSON Schema of the initial notification for the skill's references/schema.json
 * (kept in sync by a unit test); the backend fields are optional, as the agent may omit them,
 * and so is 2.6 (required only when the 'Geographical spread' criterion was met).
 */
export function reportJsonSchema(): unknown {
  return z.toJSONSchema(
    InitialNotificationSchema.partial({
      incidentReferenceCode: true,
      detectedAt: true,
      classifiedMajorAt: true,
      classificationCriteria: true,
      geographicalSpread: true,
    }),
  );
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface ReportContext {
  regulatoryCase: RegulatoryCase;
  /** Ids in the case's evidence registry (E1, E2...). */
  evidenceIds: ReadonlySet<string>;
  /** First submission of the initial notification; required for intermediate drafts. */
  initialSubmission?: Submission | null;
  /** Evidence id -> title and excerpt (intermediate quantity reuse check). */
  evidenceText?: ReadonlyMap<string, string>;
}

/** Values the backend owns, from the regulatory case. */
export function backendFields(c: RegulatoryCase): Pick<InitialNotification, (typeof BACKEND_FIELDS)[number]> {
  const note = 'Set from the regulatory case record';
  return {
    incidentReferenceCode: { value: c.entityIncidentCode, evidenceIds: [], status: 'verified', note },
    detectedAt: { value: c.awarenessAt, evidenceIds: [], status: 'verified', note },
    classifiedMajorAt: c.classifiedMajorAt
      ? { value: c.classifiedMajorAt, evidenceIds: [], status: 'verified', note }
      : { value: null, evidenceIds: [], status: 'unknown', note: 'Case is not classified as major' },
    classificationCriteria: c.classification
      ? { value: [...c.classification.criteria], evidenceIds: [], status: 'verified', note }
      : { value: null, evidenceIds: [], status: 'unknown', note: 'Case is not classified as major' },
  };
}

const REPORT_KINDS: ReadonlyArray<string> = ['initial', 'intermediate'];
const KIND_FIX = 'Set kind and the "kind" in reportJson both to nextReport from get-case-context.';

/** 2.7: "other" needs otherSpecification; any other choice must not have one. */
function discoveryErrors(f: InitialNotification['discovery']): FieldError[] {
  const field = '2.7 discovery.otherSpecification';
  if (f.value === 'other') {
    return f.otherSpecification?.trim()
      ? []
      : [{ field, problem: 'value "other" requires otherSpecification', fix: 'Add otherSpecification: one sentence on how the incident was discovered.' }];
  }
  return f.otherSpecification !== undefined
    ? [{ field, problem: 'otherSpecification is only allowed with value "other"', fix: 'Remove otherSpecification, or set value to "other".' }]
    : [];
}

/**
 * Parses and validates a draft, applies the backend overrides and completes
 * missingInformation. Errors are written for the agent to act on: each names
 * the field and what to change.
 *
 * The kind is `kind` when given, else the draft's own `kind` ("initial" when
 * absent); the two must agree.
 *
 * Rules: (1) valid JSON matching the kind's schema; (2) every evidence id
 * exists in the registry; (3) verified/inferred cite >= 1 evidence id and have
 * a value, inferred also explains itself in `note`; unknown has value null and
 * no ids; (4) backend fields are overwritten (initial: from the case;
 * intermediate: 3.1 from the initial submission record, 3.15 computed);
 * (5) every unknown field is listed in missingInformation (de-duplicated).
 */
export function validateReportDraft(input: unknown, ctx: ReportContext, kind?: unknown): ValidationResult {
  let parsedJson: unknown = input;
  if (typeof input === 'string') {
    try {
      parsedJson = JSON.parse(input);
    } catch (e) {
      return invalid([
        {
          field: 'reportJson',
          problem: `is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
          fix: 'Send the complete report as one valid JSON string.',
        },
      ]);
    }
  }
  const bodyKind = (parsedJson as { kind?: unknown } | null)?.kind;
  if (kind !== undefined && !REPORT_KINDS.includes(kind as string)) {
    return invalid([{ field: 'kind', problem: `must be "initial" or "intermediate", not ${JSON.stringify(kind)}`, fix: KIND_FIX }]);
  }
  if (kind !== undefined && bodyKind !== undefined && bodyKind !== kind) {
    return invalid([
      { field: 'kind', problem: `the input kind "${String(kind)}" does not match the report's kind ${JSON.stringify(bodyKind)}`, fix: KIND_FIX },
    ]);
  }
  if (kind === undefined && bodyKind !== undefined && !REPORT_KINDS.includes(bodyKind as string)) {
    return invalid([{ field: 'kind', problem: `the report's kind must be "initial" or "intermediate", not ${JSON.stringify(bodyKind)}`, fix: KIND_FIX }]);
  }
  const resolved = (kind ?? bodyKind ?? 'initial') as ReportKind;
  // The kind input (or the report's own kind) decides; a report JSON without "kind" gets it,
  // for both kinds. (DD-2: an initial draft without "kind" was refused although kind was "initial".)
  const withKind = parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson) ? { kind: resolved, ...parsedJson } : parsedJson;
  if (resolved === 'intermediate') {
    return validateIntermediateDraft(withKind, {
      evidenceIds: ctx.evidenceIds,
      initialSubmission: ctx.initialSubmission ?? null,
      criteria: ctx.regulatoryCase.classification?.criteria ?? [],
      ...(ctx.evidenceText ? { evidenceText: ctx.evidenceText } : {}),
    });
  }

  const parsed = AgentDraftSchema.safeParse(withKind);
  if (!parsed.success) return invalid(zodErrors(parsed.error, 'initial'));

  const criteria = ctx.regulatoryCase.classification?.criteria ?? [];
  const criterionFieldErrors = criterionErrors('initial', parsed.data, criteria);
  // A required threshold field that is missing cannot be checked further.
  if (criterionFieldErrors.some((e) => e.problem === 'is missing')) return invalid(criterionFieldErrors);
  const body = withNotApplicable('initial', { ...parsed.data, ...backendFields(ctx.regulatoryCase) } as InitialNotification, criteria);
  const errors = [
    ...criterionFieldErrors,
    ...fieldRuleErrors(body, [...BACKEND_FIELDS, ...notApplicableFields('initial', criteria).map((f) => f.key)], ctx.evidenceIds),
    ...discoveryErrors(body.discovery),
    ...factOnlyErrors(body),
  ];
  if (errors.length) return invalid(errors);
  return { ok: true, body: { ...body, missingInformation: completeMissingInformation(body) } };
}

// ---------------------------------------------------------------------------
// Skeleton (no Rovo)
// ---------------------------------------------------------------------------

export interface SkeletonEvidence {
  id: string;
  source: string;
  title: string;
  excerpt: string;
}

/**
 * A draft built only from what can be read directly: backend fields from the
 * case and the incident description from the incident evidence item (verified,
 * citing it). 2.6 is not applicable unless 'Geographical spread' was met.
 * Everything else is unknown and listed in missingInformation.
 */
export function generateSkeleton(c: RegulatoryCase, evidence: SkeletonEvidence[]): InitialNotification {
  const incident = evidence.find((e) => e.source === 'jira-issue');
  const descriptionText = incident ? [incident.title, incident.excerpt].filter((s) => s.trim()).join('\n\n') : '';
  const body: InitialNotification = {
    kind: 'initial',
    ...backendFields(c),
    description:
      incident && descriptionText
        ? { value: descriptionText, evidenceIds: [incident.id], status: 'verified', note: 'Incident summary and description, verbatim' }
        : unknownField(),
    geographicalSpread: unknownField(),
    discovery: unknownField(),
    originatesFromThirdParty: unknownField(),
    bcpActivated: unknownField(),
    otherInformation: unknownField(),
    missingInformation: [],
  };
  const withCriteria = withNotApplicable('initial', body, c.classification?.criteria ?? []);
  return { ...withCriteria, missingInformation: completeMissingInformation(withCriteria) };
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export function reportKey(issueKey: string, versionId: string): string {
  return `report:${issueKey}:${versionId}`;
}

/** v1, v2... after the highest existing vN. */
export function nextVersionId(existing: readonly string[]): string {
  const max = existing.reduce((m, id) => {
    const n = /^v(\d+)$/.exec(id)?.[1];
    return n ? Math.max(m, Number(n)) : m;
  }, 0);
  return `v${max + 1}`;
}

export interface Drafter {
  /** accountId of the user who triggered the draft. */
  createdBy?: string;
  /** Rovo drafts: accountId of the user who called save-report-draft. */
  requestedBy?: string;
}

export function newReportVersion(
  versionId: string,
  body: ReportBody,
  draftedBy: DraftedBy,
  createdAt: string,
  drafter: Drafter = {},
): ReportVersion {
  return {
    versionId,
    kind: body.kind,
    body,
    status: 'draft',
    draftedBy,
    ...(drafter.createdBy ? { createdBy: drafter.createdBy } : {}),
    ...(drafter.requestedBy ? { requestedBy: drafter.requestedBy } : {}),
    createdAt,
    prevHash: null,
  };
}
