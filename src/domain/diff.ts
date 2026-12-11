/**
 * Version history (pure, used by the panel): field-by-field comparison of two
 * report versions (Annex I 2.1-2.10) and the approved hash chain.
 *
 * No node:crypto here: the chain check compares the stored hash / prevHash
 * links only. Recomputing a hash is Verify integrity (resolver).
 */
import { REPORT_FIELDS, type FieldStatus, type InitialNotification, type ReportField, type ReportFieldKey, type ReportVersion } from './reportFields';
import type { Submission } from './submission';

export interface FieldChange {
  key: ReportFieldKey;
  annex: string;
  label: string;
  /** Set when the value differs. */
  value?: { from: unknown; to: unknown };
  /** Set when the status differs (e.g. inferred -> verified). */
  status?: { from: FieldStatus; to: FieldStatus };
  /** Evidence ids cited by `to` and not by `from`, and the reverse. */
  evidenceAdded: string[];
  evidenceRemoved: string[];
}

/** JSON with object keys sorted, so equal values compare equal whatever the key order. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export const sameValue = (a: unknown, b: unknown): boolean => stable(a) === stable(b);

/** The fields 2.1-2.10 that changed from `from` to `to`, in Annex I order; unchanged fields are left out. */
export function diffReports(from: InitialNotification, to: InitialNotification): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const { key, annex, label } of REPORT_FIELDS) {
    const a = from[key] as ReportField<unknown>;
    const b = to[key] as ReportField<unknown>;
    const before = new Set(a.evidenceIds);
    const after = new Set(b.evidenceIds);
    const change: FieldChange = {
      key,
      annex,
      label,
      evidenceAdded: b.evidenceIds.filter((id) => !before.has(id)),
      evidenceRemoved: a.evidenceIds.filter((id) => !after.has(id)),
    };
    if (!sameValue(a.value, b.value)) change.value = { from: a.value, to: b.value };
    if (a.status !== b.status) change.status = { from: a.status, to: b.status };
    if (change.value || change.status || change.evidenceAdded.length || change.evidenceRemoved.length) {
      changes.push(change);
    }
  }
  return changes;
}

/** Default comparison: the previous version against the latest (the latest alone when there is one). */
export function defaultComparePair(versionIds: string[]): { from: string; to: string } | null {
  if (versionIds.length === 0) return null;
  const to = versionIds[versionIds.length - 1];
  return { from: versionIds[versionIds.length - 2] ?? to, to };
}

/** First 12 hex characters of a hash, for display. */
export const shortHash = (hash: string | null | undefined): string => (hash ? hash.slice(0, 12) : '—');

export interface ChainLink {
  versionId: string;
  hash: string | null;
  prevHash: string | null;
  /** prevHash equals the hash of the previous approved version (null for the first) and the hash is present. */
  linked: boolean;
}

export interface ApprovedChain {
  links: ChainLink[];
  broken: boolean;
}

/** The approved versions in version order, each checked against the one before it. */
export function approvedChain(versions: ReportVersion[]): ApprovedChain {
  const links: ChainLink[] = [];
  let previous: string | null = null;
  for (const v of versions) {
    if (v.status !== 'approved') continue;
    const hash = v.hash ?? null;
    const prevHash = v.prevHash ?? null;
    links.push({ versionId: v.versionId, hash, prevHash, linked: hash !== null && prevHash === previous });
    previous = hash;
  }
  return { links, broken: links.some((l) => !l.linked) };
}

/**
 * "Approved chain: v3 (ca320e75fb4a) → v5 (…) → submitted (ref …)"; a link whose
 * prevHash does not match is marked ✗. A version recorded as submitted is
 * followed by "→ submitted (ref {regulatorReference})".
 */
export function chainSummary(chain: ApprovedChain, submissions: Array<Pick<Submission, 'versionId' | 'regulatorReference'>> = []): string {
  if (chain.links.length === 0) return 'Approved chain: no approved version yet';
  const parts = chain.links.map((l) => {
    const link = `${l.versionId} (${shortHash(l.hash)})${l.linked ? '' : ' ✗'}`;
    const sub = submissions.find((x) => x.versionId === l.versionId);
    return sub ? `${link} → submitted (ref ${sub.regulatorReference})` : link;
  });
  return `Approved chain: ${parts.join(' → ')}${chain.broken ? ' — chain broken' : ''}`;
}

/** A value change is shown as separate Before / After blocks when either side is longer than this. */
export const LONG_VALUE_CHARS = 200;
/** Characters shown in a collapsed Before / After block. */
export const PREVIEW_CHARS = 160;

const charCount = (s: string): number => Array.from(s).length;

export const isLongChange = (from: string, to: string): boolean =>
  charCount(from) > LONG_VALUE_CHARS || charCount(to) > LONG_VALUE_CHARS;

/** The first `max` characters plus "…", or the text itself when it fits. */
export function preview(text: string, max = PREVIEW_CHARS): { text: string; truncated: boolean } {
  const chars = Array.from(text);
  return chars.length > max ? { text: `${chars.slice(0, max).join('')}…`, truncated: true } : { text, truncated: false };
}

/** Status shown in the version history (display only; the stored status is unchanged). */
export type HistoryStatus = ReportVersion['status'] | 'superseded' | 'submitted';

/**
 * A draft with a newer version after it is "superseded"; an approved version
 * recorded as submitted to the regulator is "submitted".
 */
export function historyStatus(v: ReportVersion, latestVersionId: string | undefined, submitted = false): HistoryStatus {
  if (v.status === 'approved' && submitted) return 'submitted';
  if (v.status === 'draft' && latestVersionId !== undefined && v.versionId !== latestVersionId) return 'superseded';
  return v.status;
}
