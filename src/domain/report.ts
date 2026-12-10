/**
 * DORA initial notification draft: schema, validation, backend overrides and
 * the no-Rovo skeleton generator. Pure (zod only), shared by the Rovo action
 * save-report-draft and the panel's "Generate skeleton" resolver, so both
 * paths store exactly the same shape.
 *
 * Field numbers follow Annex I (initial notification) of the DORA incident
 * reporting ITS, as given in the product spec.
 */
import { z } from 'zod';
import type { RegulatoryCase } from './regulatoryCase';

export {
  REPORT_FIELDS,
  requesterOf,
  statusCounts,
  type DraftedBy,
  type FieldStatus,
  type ReportReview,
  type ReportStatus,
  type InitialNotification,
  type ReportField,
  type ReportFieldKey,
  type ReportVersion,
} from './reportFields';
import {
  REPORT_FIELDS,
  type DraftedBy,
  type InitialNotification,
  type ReportField,
  type ReportFieldKey,
  type ReportVersion,
} from './reportFields';

/** Fields the backend always sets from the regulatory case; agent values are discarded. */
export const BACKEND_FIELDS = [
  'incidentReferenceCode',
  'detectedAt',
  'classifiedMajorAt',
  'classificationCriteria',
] as const satisfies ReadonlyArray<ReportFieldKey>;

const isBackendField = (key: ReportFieldKey): boolean => (BACKEND_FIELDS as ReadonlyArray<string>).includes(key);

// ---------------------------------------------------------------------------
// zod schema
// ---------------------------------------------------------------------------

const fieldOf = <T extends z.ZodTypeAny>(value: T) =>
  z.object({
    value: value.nullable(),
    evidenceIds: z.array(z.string()),
    status: z.enum(['verified', 'inferred', 'unknown']),
    note: z.string().optional(),
  });

const stringField = fieldOf(z.string());
const stringListField = fieldOf(z.array(z.string()));
const booleanField = fieldOf(z.boolean());

export const InitialNotificationSchema = z.object({
  kind: z.literal('initial'),
  incidentReferenceCode: stringField,
  detectedAt: stringField,
  classifiedMajorAt: stringField,
  description: stringField,
  classificationCriteria: stringListField,
  geographicalSpread: stringListField,
  discovery: stringField,
  originatesFromThirdParty: booleanField,
  bcpActivated: booleanField,
  otherInformation: stringField,
  missingInformation: z.array(z.string()),
});

/**
 * What the agent may send: the backend-set fields can be omitted (they are
 * overwritten anyway), so a draft is not rejected only for leaving them out.
 */
const AgentDraftSchema = InitialNotificationSchema.extend({
  incidentReferenceCode: stringField.optional(),
  detectedAt: stringField.optional(),
  classifiedMajorAt: stringField.optional(),
  classificationCriteria: stringListField.optional(),
  missingInformation: z.array(z.string()).default([]),
});

/** JSON Schema for the skill's references/schema.json (kept in sync by a unit test). */
export function reportJsonSchema(): unknown {
  return z.toJSONSchema(InitialNotificationSchema);
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface ReportContext {
  regulatoryCase: RegulatoryCase;
  /** Ids in the case's evidence registry (E1, E2...). */
  evidenceIds: ReadonlySet<string>;
}

export type ValidationResult =
  | { ok: true; body: InitialNotification }
  | { ok: false; errorCode: 'SCHEMA_INVALID'; errors: string[] };

function invalid(errors: string[]): ValidationResult {
  return { ok: false, errorCode: 'SCHEMA_INVALID', errors };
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

function hasValue(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/**
 * Parses and validates a draft, applies the backend overrides and completes
 * missingInformation. Errors are written for the agent to act on: each names
 * the field and what to change.
 *
 * Rules: (1) valid JSON matching the schema; (2) every evidence id exists in
 * the registry; (3) verified/inferred cite >= 1 evidence id and have a value,
 * inferred also explains itself in `note`; unknown has value null and no ids;
 * (4) backend fields are overwritten from the case; (5) every unknown field
 * is listed in missingInformation (de-duplicated).
 */
export function validateReportDraft(input: unknown, ctx: ReportContext): ValidationResult {
  let parsedJson: unknown = input;
  if (typeof input === 'string') {
    try {
      parsedJson = JSON.parse(input);
    } catch (e) {
      return invalid([`reportJson is not valid JSON: ${e instanceof Error ? e.message : String(e)}`]);
    }
  }

  const parsed = AgentDraftSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return invalid(
      parsed.error.issues.map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`),
    );
  }

  const body: InitialNotification = { ...parsed.data, ...backendFields(ctx.regulatoryCase) } as InitialNotification;

  const errors: string[] = [];
  const known = [...ctx.evidenceIds].join(', ') || 'none';
  for (const { key } of REPORT_FIELDS) {
    if (isBackendField(key)) continue;
    const f = body[key] as ReportField<unknown>;
    for (const id of f.evidenceIds) {
      if (!ctx.evidenceIds.has(id)) errors.push(`${key}.evidenceIds: "${id}" is not in the evidence registry (valid: ${known})`);
    }
    if (f.status === 'unknown') {
      if (f.value !== null) errors.push(`${key}: status "unknown" requires value null`);
      if (f.evidenceIds.length > 0) errors.push(`${key}: status "unknown" requires an empty evidenceIds list`);
    } else {
      if (f.evidenceIds.length === 0) errors.push(`${key}: status "${f.status}" must cite at least one evidence id`);
      if (!hasValue(f.value)) errors.push(`${key}: status "${f.status}" requires a non-empty value; use status "unknown" instead`);
      if (f.status === 'inferred' && !f.note?.trim()) errors.push(`${key}: status "inferred" requires a note explaining the inference`);
    }
  }
  if (errors.length) return invalid(errors);

  return { ok: true, body: { ...body, missingInformation: completeMissingInformation(body) } };
}

/** Agent entries first (trimmed, de-duplicated), then one entry per unknown field not already mentioned. */
export function completeMissingInformation(body: InitialNotification): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (s: string) => {
    const t = s.trim();
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  };
  body.missingInformation.forEach(push);
  for (const { key, label, annex } of REPORT_FIELDS) {
    if ((body[key] as ReportField<unknown>).status !== 'unknown') continue;
    const mentioned = out.some((m) => {
      const l = m.toLowerCase();
      return l.includes(key.toLowerCase()) || l.includes(label.toLowerCase());
    });
    if (!mentioned) push(`${label} (Annex I ${annex}): not supported by collected evidence`);
  }
  return out;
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

const unknownField = <T>(): ReportField<T> => ({ value: null, evidenceIds: [], status: 'unknown' });

/**
 * A draft built only from what can be read directly: backend fields from the
 * case and the incident description from the incident evidence item (verified,
 * citing it). Everything else is unknown and listed in missingInformation.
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
  return { ...body, missingInformation: completeMissingInformation(body) };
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
  body: InitialNotification,
  draftedBy: DraftedBy,
  createdAt: string,
  drafter: Drafter = {},
): ReportVersion {
  return {
    versionId,
    kind: 'initial',
    body,
    status: 'draft',
    draftedBy,
    ...(drafter.createdBy ? { createdBy: drafter.createdBy } : {}),
    ...(drafter.requestedBy ? { requestedBy: drafter.requestedBy } : {}),
    createdAt,
    prevHash: null,
  };
}
