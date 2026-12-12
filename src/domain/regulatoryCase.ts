/**
 * Regulatory case lifecycle for DORA major ICT incident classification.
 *
 * Pure TypeScript, no Forge dependencies, so the state transitions can be
 * unit tested without an Atlassian account. Persistence (Forge KVS) lives in
 * the resolver; this module only decides what a valid case looks like and
 * which transitions are allowed:
 *
 *   (no case) --openCase--> open --classifyAsMajor--> classified
 *
 * There is deliberately no transition back: once classified as major, the
 * classification record (who decided, when, on what criteria) is immutable
 * through this API.
 */

import { parseJiraDateTime } from './jiraDate';
import type { Submission } from './submission';

/**
 * The seven classification criteria of Annex II field 2.5 of ITS 2025/302
 * (docs/its-2025-302.pdf), in the official order and wording (first letter
 * capitalised). The ids are stable keys of stored cases.
 */
export const MAJOR_CRITERIA = [
  { id: 'clients-transactions', label: 'Clients, financial counterparts and transactions affected' },
  { id: 'reputational-impact', label: 'Reputational impact' },
  { id: 'duration-downtime', label: 'Duration and service downtime' },
  { id: 'geographical-spread', label: 'Geographical spread' },
  { id: 'data-losses', label: 'Data losses' },
  { id: 'critical-services', label: 'Critical services affected' },
  { id: 'economic-impact', label: 'Economic impact' },
] as const;

export type MajorCriterionId = (typeof MAJOR_CRITERIA)[number]['id'];

const CRITERION_IDS: ReadonlySet<string> = new Set(MAJOR_CRITERIA.map((c) => c.id));

export interface RegulatoryEntity {
  name: string;
  lei: string;
  type: string;
  memberState: string;
}

export interface Classification {
  criteria: MajorCriterionId[];
  /**
   * Data losses meet the threshold of Delegated Regulation (EU) 2024/1772 Art. 9(5)(b)
   * (successful, malicious and unauthorised access). Absent on cases classified before it was asked.
   */
  dataLossesArt95b?: boolean;
  /** Atlassian accountId of the decider, taken from resolver context only. */
  decidedBy: string;
  /** ISO 8601 UTC timestamp of the decision. */
  decidedAt: string;
  rationale: string;
}

export interface RegulatoryCase {
  issueKey: string;
  entityIncidentCode: string;
  entity: RegulatoryEntity;
  /** ISO 8601 UTC timestamp of when the entity became aware of the incident. */
  awarenessAt: string;
  /** ISO 8601 UTC; when the incident was classified as major (entered by the decider, defaults to decidedAt). */
  classifiedMajorAt?: string;
  classification?: Classification;
  /** Confluence space for runbooks and evidence on this case (demo scenario); else RUNBOOK_SPACE_KEY. */
  runbookSpaceKey?: string;
  /** Report versions in creation order (report:{issueKey}:{versionId}). */
  reportVersionIds?: string[];
  /** Approved versions recorded as submitted to the regulator, in recording order. */
  submissions?: Submission[];
  /** Random id of the last write, for optimistic concurrency (storage.updateCase). */
  writeId?: string;
}

export type PanelState = 'no-case' | 'open' | 'classified';

export function panelState(regulatoryCase: RegulatoryCase | null | undefined): PanelState {
  if (!regulatoryCase) return 'no-case';
  return regulatoryCase.classification ? 'classified' : 'open';
}

/** KVS key for an issue's regulatory case. */
export function caseKey(issueKey: string): string {
  return `case:${issueKey}`;
}

/**
 * Parses a user-supplied awareness timestamp. Accepts ISO 8601 with a zone
 * and Jira's `+0200` offset format; refuses zone-less values rather than
 * guessing a time zone. Returns a normalized ISO UTC string.
 */
export function parseAwarenessAt(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new RangeError('awarenessAt is required');
  }
  const parsed = parseJiraDateTime(value.trim());
  if (!parsed) {
    throw new RangeError(`awarenessAt "${value}" is not a parseable timestamp with a time zone`);
  }
  return parsed.toISOString();
}

/** Allowance for clock differences between the browser and the server. */
export const CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Validates a user-entered classification time: a timestamp with a zone, not
 * before awarenessAt and not after now (beyond CLOCK_SKEW_MS). Returns ISO UTC.
 */
export function validateClassifiedMajorAt(value: unknown, awarenessAt: string, now: Date): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new RangeError('classifiedMajorAt is required');
  }
  const parsed = parseJiraDateTime(value.trim());
  if (!parsed) {
    throw new RangeError(`classifiedMajorAt "${value}" is not a parseable timestamp with a time zone`);
  }
  if (parsed.getTime() < new Date(awarenessAt).getTime()) {
    throw new RangeError(`Classification time cannot be before the awareness time (${awarenessAt})`);
  }
  if (parsed.getTime() > now.getTime() + CLOCK_SKEW_MS) {
    throw new RangeError('Classification time cannot be in the future');
  }
  return parsed.toISOString();
}

export interface OpenCaseInput {
  issueKey: string;
  awarenessAt: unknown;
  entity: RegulatoryEntity;
  entityIncidentCode: string;
  /** Injectable clock for tests; defaults to now. */
  now?: Date;
}

export function openCase(input: OpenCaseInput): RegulatoryCase {
  if (!input.issueKey || typeof input.issueKey !== 'string') {
    throw new RangeError('issueKey is required');
  }
  const awarenessAt = parseAwarenessAt(input.awarenessAt);
  const now = input.now ?? new Date();
  // Small clock-skew allowance; awareness in the future is a data entry error.
  if (new Date(awarenessAt).getTime() > now.getTime() + CLOCK_SKEW_MS) {
    throw new RangeError('awarenessAt cannot be in the future');
  }
  return {
    issueKey: input.issueKey,
    entityIncidentCode: input.entityIncidentCode,
    entity: { ...input.entity },
    awarenessAt,
  };
}

export interface ClassifyInput {
  criteria: unknown;
  rationale: unknown;
  /** Must come from the resolver context accountId, never from the frontend. */
  decidedBy: string;
  /** When the incident was classified as major; defaults to now. */
  classifiedMajorAt?: unknown;
  /** Data losses meet Art. 9(5)(b) of Delegated Regulation (EU) 2024/1772; only with 'data-losses'. */
  dataLossesArt95b?: unknown;
  /** Injectable clock for tests; defaults to now. */
  now?: Date;
}

export function validateCriteria(value: unknown): MajorCriterionId[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new RangeError('Select at least one major-incident criterion');
  }
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !CRITERION_IDS.has(item)) {
      throw new RangeError(`Unknown major-incident criterion: ${String(item)}`);
    }
    seen.add(item);
  }
  // Stable order: the order criteria are defined in, not click order.
  return MAJOR_CRITERIA.map((c) => c.id).filter((id) => seen.has(id));
}

/** Form text for Art. 9(5)(b) of Delegated Regulation (EU) 2024/1772 (docs/delegated-2024-1772.pdf p.8). */
export const ART_9_5_B_LABEL =
  'Successful, malicious and unauthorised access to network and information systems that may result in data losses (Art. 9(5)(b))';

export const ART_8_1_ERROR =
  'Not a major incident under Art. 8(1) of Delegated Regulation (EU) 2024/1772: critical services must be affected, plus either the Art. 9(5)(b) data-loss threshold or at least two other criteria.';

/**
 * Delegated Regulation (EU) 2024/1772 Art. 8(1) (p.7): major where critical services are
 * affected (Art. 6) and either (a) the Art. 9(5)(b) threshold is met or (b) two or more of
 * the other thresholds of Art. 9(1) to (6) are met.
 */
export function meetsArt81(criteria: readonly MajorCriterionId[], dataLossesArt95b: boolean): boolean {
  if (!criteria.includes('critical-services')) return false;
  if (dataLossesArt95b && criteria.includes('data-losses')) return true;
  return criteria.filter((c) => c !== 'critical-services').length >= 2;
}

function validateDataLossesArt95b(value: unknown, criteria: readonly MajorCriterionId[]): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw new RangeError('dataLossesArt95b must be true or false');
  if (value && !criteria.includes('data-losses')) {
    throw new RangeError('The Art. 9(5)(b) threshold can only be selected with Data losses');
  }
  return value;
}

export function classifyAsMajor(
  existing: RegulatoryCase | null | undefined,
  input: ClassifyInput,
): RegulatoryCase {
  if (!existing) {
    throw new RangeError('No regulatory case is open for this issue');
  }
  if (existing.classification) {
    throw new RangeError('This incident has already been classified as major');
  }
  if (!input.decidedBy || typeof input.decidedBy !== 'string') {
    throw new RangeError('decidedBy (accountId) is required');
  }
  const criteria = validateCriteria(input.criteria);
  const dataLossesArt95b = validateDataLossesArt95b(input.dataLossesArt95b, criteria);
  if (!meetsArt81(criteria, dataLossesArt95b)) throw new RangeError(ART_8_1_ERROR);
  const rationale = typeof input.rationale === 'string' ? input.rationale.trim() : '';
  if (rationale === '') {
    throw new RangeError('A classification rationale is required');
  }
  const now = input.now ?? new Date();
  const decidedAt = now.toISOString();
  const classifiedMajorAt =
    input.classifiedMajorAt === undefined || input.classifiedMajorAt === null || input.classifiedMajorAt === ''
      ? decidedAt
      : validateClassifiedMajorAt(input.classifiedMajorAt, existing.awarenessAt, now);
  if (new Date(classifiedMajorAt).getTime() < new Date(existing.awarenessAt).getTime()) {
    throw new RangeError('Classification cannot precede awarenessAt');
  }
  return {
    ...existing,
    classifiedMajorAt,
    classification: {
      criteria,
      dataLossesArt95b,
      decidedBy: input.decidedBy,
      decidedAt,
      rationale,
    },
  };
}

/** Structural check for values read back from KVS. */
export function isRegulatoryCase(value: unknown): value is RegulatoryCase {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  const entity = v.entity as Record<string, unknown> | undefined;
  return (
    typeof v.issueKey === 'string' &&
    typeof v.entityIncidentCode === 'string' &&
    typeof v.awarenessAt === 'string' &&
    !!entity &&
    typeof entity.name === 'string' &&
    typeof entity.lei === 'string' &&
    typeof entity.type === 'string' &&
    typeof entity.memberState === 'string'
  );
}
