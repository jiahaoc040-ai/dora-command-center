/**
 * Rules shared by every report kind (zod field shape, status rules,
 * missingInformation), used by report.ts and intermediateReport.ts.
 */
import { z } from 'zod';
import { fieldOf, fieldsFor, type ReportBody, type ReportField } from './reportFields';

export const fieldSchema = <T extends z.ZodTypeAny>(value: T) =>
  z.object({
    value: value.nullable(),
    evidenceIds: z.array(z.string()),
    status: z.enum(['verified', 'inferred', 'unknown']),
    note: z.string().optional(),
  });

export const unknownField = <T>(note?: string): ReportField<T> => ({
  value: null,
  evidenceIds: [],
  status: 'unknown',
  ...(note ? { note } : {}),
});

export type ValidationResult<B extends ReportBody = ReportBody> =
  | { ok: true; body: B }
  | { ok: false; errorCode: 'SCHEMA_INVALID'; errors: string[] };

export function invalid(errors: string[]): { ok: false; errorCode: 'SCHEMA_INVALID'; errors: string[] } {
  return { ok: false, errorCode: 'SCHEMA_INVALID', errors };
}

export const zodErrors = (error: z.ZodError): string[] =>
  error.issues.map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`);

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
): string[] {
  const errors: string[] = [];
  const known = [...evidenceIds].join(', ') || 'none';
  for (const { key } of fieldsFor(body.kind)) {
    if (backendKeys.includes(key)) continue;
    const f = fieldOf(body, key);
    for (const id of f.evidenceIds) {
      if (!evidenceIds.has(id)) errors.push(`${key}.evidenceIds: "${id}" is not in the evidence registry (valid: ${known})`);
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
  return errors;
}

/** Agent entries first (trimmed, de-duplicated), then one entry per unknown field not already mentioned. */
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
  body.missingInformation.forEach(push);
  for (const { key, label, annex } of fieldsFor(body.kind)) {
    if (fieldOf(body, key).status !== 'unknown') continue;
    // "Annex I 2.1" must not match "Annex I 2.10".
    const byNumber = new RegExp(`annex i ${annex.replace('.', '\\.')}(?![0-9])`);
    const mentioned = out.some((m) => {
      const l = m.toLowerCase();
      return l.includes(key.toLowerCase()) || l.includes(label.toLowerCase()) || byNumber.test(l);
    });
    if (!mentioned) push(`${label} (Annex I ${annex}): not supported by collected evidence`);
  }
  return out;
}
