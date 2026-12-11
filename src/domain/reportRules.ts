/**
 * Rules shared by every report kind (zod field shape, status rules,
 * missingInformation), used by report.ts and intermediateReport.ts.
 */
import { z } from 'zod';
import { MAJOR_CRITERIA } from './regulatoryCase';
import { fieldOf, fieldsFor, isFactOnly, notApplicableFields, type ReportBody, type ReportField, type ReportKind } from './reportFields';

export const fieldSchema = <T extends z.ZodTypeAny>(value: T) =>
  z.object({
    value: value.nullable(),
    evidenceIds: z.array(z.string()),
    status: z.enum(['verified', 'inferred', 'unknown', 'not-applicable']),
    note: z.string().optional(),
  });

export const unknownField = <T>(note?: string): ReportField<T> => ({
  value: null,
  evidenceIds: [],
  status: 'unknown',
  ...(note ? { note } : {}),
});

/**
 * One validation error, written for the agent to act on: which field (Annex I
 * number and JSON path, e.g. "2.9 bcpActivated"), what is wrong, how to fix it.
 */
export interface FieldError {
  field: string;
  problem: string;
  fix: string;
}

export type ValidationResult<B extends ReportBody = ReportBody> =
  | { ok: true; body: B }
  | { ok: false; errorCode: 'SCHEMA_INVALID'; fieldErrors: FieldError[] };

export function invalid(fieldErrors: FieldError[]): { ok: false; errorCode: 'SCHEMA_INVALID'; fieldErrors: FieldError[] } {
  return { ok: false, errorCode: 'SCHEMA_INVALID', fieldErrors };
}

/** "2.9 bcpActivated", "2.6 geographicalSpread.value.0"; paths outside the Annex stay as they are. */
export function fieldName(kind: ReportKind, path: string): string {
  const annex = fieldsFor(kind).find((f) => f.key === path.split('.')[0])?.annex;
  return annex ? `${annex} ${path}` : path;
}

const UNKNOWN_FIX = 'use status "unknown" with value null and evidenceIds []';
const MISSING_FIX = `Add the field as { "value", "evidenceIds", "status" }; if the evidence does not support a value, ${UNKNOWN_FIX}.`;

export const zodErrors = (error: z.ZodError, kind: ReportKind): FieldError[] =>
  error.issues.map((i) => {
    const path = i.path.length ? i.path.join('.') : '(root)';
    const missing = i.code === 'invalid_type' && i.message.endsWith('received undefined');
    return {
      field: fieldName(kind, path),
      problem: missing ? 'is missing' : i.message,
      fix: missing ? MISSING_FIX : 'Use the value type and choices the dora-report-skill gives for this field.',
    };
  });

function hasValue(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/**
 * Status rules for the fields the agent fills (backend fields are skipped):
 * every evidence id exists in the registry; verified/inferred cite >= 1 id and
 * have a value, inferred also explains itself in `note`; unknown has value
 * null and no ids.
 */
export function fieldRuleErrors(
  body: ReportBody,
  backendKeys: ReadonlyArray<string>,
  evidenceIds: ReadonlySet<string>,
): FieldError[] {
  const errors: FieldError[] = [];
  const known = [...evidenceIds].join(', ') || 'none';
  for (const { key, annex } of fieldsFor(body.kind)) {
    if (backendKeys.includes(key)) continue;
    const f = fieldOf(body, key);
    const err = (path: string, problem: string, fix: string) => errors.push({ field: `${annex} ${path}`, problem, fix });
    for (const id of f.evidenceIds) {
      if (!evidenceIds.has(id)) {
        err(`${key}.evidenceIds`, `"${id}" is not in the evidence registry`, `Cite only evidence ids from get-case-context: ${known}.`);
      }
    }
    if (f.status === 'not-applicable') {
      err(
        key,
        'status "not-applicable" is only for threshold fields whose classification criterion was not met',
        `Use "verified", "inferred" or "unknown"; for an unknown value, ${UNKNOWN_FIX}.`,
      );
      continue;
    }
    if (f.status === 'unknown') {
      if (f.value !== null) {
        err(key, 'status "unknown" requires value null', 'Set value to null, or cite evidence and use status "verified" or "inferred".');
      }
      if (f.evidenceIds.length > 0) err(key, 'status "unknown" requires an empty evidenceIds list', 'Set evidenceIds to [].');
    } else {
      if (f.evidenceIds.length === 0) {
        err(key, `status "${f.status}" must cite at least one evidence id`, `Cite the evidence id that supports the value, or ${UNKNOWN_FIX}.`);
      }
      if (!hasValue(f.value)) err(key, `status "${f.status}" requires a non-empty value`, `${UNKNOWN_FIX[0].toUpperCase()}${UNKNOWN_FIX.slice(1)}.`);
      if (f.status === 'inferred' && !f.note?.trim()) {
        err(key, 'cannot be inferred without a note', `Add a one-sentence note explaining the inference, or ${UNKNOWN_FIX}.`);
      }
    }
  }
  return errors;
}

/**
 * Second line of defence for fact-only fields: a "verified" note that reads as
 * an inference or as a conclusion from missing evidence.
 */
export const INFERENCE_NOTE =
  /\b(infer\w*|impl(?:y|ies|ied)|likely|unlikely|presum\w*|assum\w*|probabl[ey]|suggest\w*|appears?|seems?|no (?:evidence|indication|mention|record|sign)|not (?:mentioned|stated|indicated|documented)|does not (?:mention|say|state)|absence)\b/i;

const FACT_ONLY_FIX =
  'Use status "verified" only when the cited evidence states it directly; otherwise use status "unknown" with value null and evidenceIds [], and say in missingInformation whom to ask.';

/**
 * Fact-only fields (inferenceAllowed: false; whether something happened, was
 * activated or was reported): never "inferred", and a "verified" note must
 * not read as an inference.
 */
export function factOnlyErrors(body: ReportBody): FieldError[] {
  const errors: FieldError[] = [];
  for (const f of fieldsFor(body.kind)) {
    if (!isFactOnly(f)) continue;
    const field = fieldOf(body, f.key);
    if (field.status === 'inferred') {
      errors.push({ field: `${f.annex} ${f.key}`, problem: 'is fact-only: it cannot be inferred', fix: FACT_ONLY_FIX });
    } else if (field.status === 'verified') {
      const hit = field.note ? INFERENCE_NOTE.exec(field.note) : null;
      if (hit) {
        errors.push({
          field: `${f.annex} ${f.key}.note`,
          problem: `is fact-only, and the note reads as an inference ("${hit[0]}")`,
          fix: FACT_ONLY_FIX,
        });
      }
    }
  }
  return errors;
}

/** One line per error, for logs and the panel: "2.9 bcpActivated: problem". */
export const fieldErrorText = (e: FieldError): string => `${e.field}: ${e.problem}`;

/** Whether a missingInformation entry is about a field (its key, its name, or "Annex I 3.20"). */
export function mentions(entry: string, f: { key: string; label: string; annex: string }): boolean {
  const l = entry.toLowerCase();
  // "Annex I 2.1" must not match "Annex I 2.10".
  const byNumber = new RegExp(`annex i ${f.annex.replace('.', '\\.')}(?![0-9])`);
  return l.includes(f.key.toLowerCase()) || l.includes(f.label.toLowerCase()) || byNumber.test(l);
}

/**
 * Agent entries first (trimmed, de-duplicated; entries about not-applicable
 * fields dropped), then one entry per unknown field not already mentioned.
 */
export function completeMissingInformation(body: ReportBody): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (s: string) => {
    const t = s.trim();
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  };
  const notApplicable = fieldsFor(body.kind).filter((f) => fieldOf(body, f.key).status === 'not-applicable');
  body.missingInformation.filter((m) => !notApplicable.some((f) => mentions(m, f))).forEach(push);
  for (const f of fieldsFor(body.kind)) {
    if (fieldOf(body, f.key).status !== 'unknown') continue;
    if (!out.some((m) => mentions(m, f))) push(`${f.label} (Annex I ${f.annex}): not supported by collected evidence`);
  }
  return out;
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
 * Threshold fields (2.6, 3.18-3.20): when their criterion is not among the
 * case's criteria they must be left out (or empty); when it is, they are
 * required like any field.
 */
export function criterionErrors(kind: ReportKind, sent: object, criteria: ReadonlyArray<string>): FieldError[] {
  const errors: FieldError[] = [];
  for (const f of fieldsFor(kind)) {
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
export function withNotApplicable<T extends ReportBody>(kind: ReportKind, body: T, criteria: ReadonlyArray<string>): T {
  const out = { ...body } as unknown as Record<string, ReportField<unknown>>;
  for (const f of notApplicableFields(kind, criteria)) out[f.key] = notApplicableField(f.criterion!);
  return out as unknown as T;
}
