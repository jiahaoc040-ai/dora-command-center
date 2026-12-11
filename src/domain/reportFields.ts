/**
 * Report types and the Annex I field catalogue of Commission Implementing
 * Regulation (EU) 2025/302 (docs/its-2025-302.pdf), without zod, so the panel
 * bundle can import them. Schema and validation live in report.ts and
 * intermediateReport.ts.
 */
import type { MajorCriterionId } from './regulatoryCase';

/**
 * not-applicable: a threshold field whose classification criterion was not met
 * (Annex II "Yes, if '…' criterion is met"); set by the backend, empty.
 */
export type FieldStatus = 'verified' | 'inferred' | 'unknown' | 'not-applicable';
/** The statuses counted for the agent, the panel and the approval acknowledgement. */
export type CountedStatus = Exclude<FieldStatus, 'not-applicable'>;

export interface ReportField<T = string> {
  value: T | null;
  evidenceIds: string[];
  status: FieldStatus;
  note?: string;
  /** Description that goes with the choice "other" (2.7 Discovery). */
  otherSpecification?: string;
}

export interface InitialNotification {
  kind: 'initial';
  incidentReferenceCode: ReportField; // 2.1
  detectedAt: ReportField; // 2.2
  classifiedMajorAt: ReportField; // 2.3
  description: ReportField; // 2.4
  classificationCriteria: ReportField<string[]>; // 2.5
  /** ISO 3166-1 alpha-2 codes (new drafts; older versions may hold free text). */
  geographicalSpread: ReportField<string[]>; // 2.6
  /** One of DISCOVERY_CHOICES (new drafts; older versions may hold free text). */
  discovery: ReportField; // 2.7
  originatesFromThirdParty: ReportField<boolean>; // 2.8
  bcpActivated: ReportField<boolean>; // 2.9
  otherInformation: ReportField; // 2.10
  missingInformation: string[];
}

export type ReportFieldKey = Exclude<keyof InitialNotification, 'kind' | 'missingInformation'>;

/**
 * Intermediate report, MVP fields only (Annex I 3.x). The other Annex I
 * fields are listed in INTERMEDIATE_ANNEX without a key and shown as
 * "Not assessed (outside MVP scope)".
 */
export interface IntermediateReport {
  kind: 'intermediate';
  competentAuthorityReference: ReportField; // 3.1
  occurredAt: ReportField; // 3.2
  recoveredAt: ReportField; // 3.3
  clientsAffected: ReportField<number>; // 3.4
  clientsAffectedPercent: ReportField<number>; // 3.5
  transactionsAffected: ReportField<number>; // 3.9
  transactionsAffectedPercent: ReportField<number>; // 3.10
  transactionsValue: ReportField<number>; // 3.11
  duration: ReportField; // 3.15
  serviceDowntime: ReportField; // 3.16
  memberStateImpactTypes: ReportField<string[]>; // 3.18
  memberStateImpactDescription: ReportField; // 3.19
  dataLosses: ReportField<string[]>; // 3.20
  criticalServicesAffected: ReportField; // 3.22
  incidentTypes: ReportField<string[]>; // 3.23
  otherAuthoritiesReported: ReportField<string[]>; // 3.31
  temporaryActionsDescription: ReportField; // 3.34
  missingInformation: string[];
}

export type IntermediateFieldKey = Exclude<keyof IntermediateReport, 'kind' | 'missingInformation'>;

export type ReportKind = 'initial' | 'intermediate';

export type ReportBody = InitialNotification | IntermediateReport;

export const REPORT_KIND_LABEL: Record<ReportKind, string> = {
  initial: 'initial notification',
  intermediate: 'intermediate report',
};

export type DraftedBy = 'rovo-agent' | 'skeleton-generator';

export type ReportStatus = 'draft' | 'approved' | 'changes-requested';

export interface ReportReview {
  /** accountId of the reviewer, from resolver context. */
  reviewer: string;
  reason: string;
  reviewedAt: string;
}

export interface ReportVersion {
  versionId: string;
  kind: ReportKind;
  body: ReportBody;
  status: ReportStatus;
  draftedBy: DraftedBy;
  /** accountId from the invocation context (the user who triggered the draft). */
  createdBy?: string;
  /** Rovo drafts: accountId of the user who called save-report-draft (context, never input). */
  requestedBy?: string;
  createdAt: string;
  /** Set on approval. */
  approvedBy?: string;
  approvedAt?: string;
  /** SHA-256 (hex) of canonicalJSON({ body, approvedBy, approvedAt, prevHash }); set on approval. */
  hash?: string;
  /** Hash of the case's previous approved version; null for the first. Set on approval. */
  prevHash: string | null;
  /** Reason for late submission, required when approved after the initial deadline; part of the hash. */
  lateSubmissionReason?: string;
  /** Per-part hashes at approval, to name the parts that changed when verification fails. */
  fieldHashes?: Record<string, string>;
  /** Set by Request changes. */
  review?: ReportReview;
}

/** Who asked for the draft: the four-eyes rule forbids this person from approving it. */
export const requesterOf = (v: Pick<ReportVersion, 'requestedBy' | 'createdBy'>): string | undefined =>
  v.requestedBy ?? v.createdBy;

/** Counts for the agent's closing summary, the panel and the approval check (MVP fields only). */
export function statusCounts(body: ReportBody): Record<CountedStatus, number> {
  const counts: Record<CountedStatus, number> = { verified: 0, inferred: 0, unknown: 0 };
  for (const { key } of fieldsFor(body.kind)) {
    const status = fieldOf(body, key).status;
    if (status !== 'not-applicable') counts[status]++;
  }
  return counts;
}

export interface FieldInfo {
  key: string;
  /** Official name in Annex I of Implementing Regulation (EU) 2025/302. */
  label: string;
  /** Annex I field number. */
  annex: string;
  /**
   * false for fact-only fields: whether something happened, was activated or
   * was reported. They are verified (the evidence states it) or unknown, never
   * inferred, and never concluded from the absence of evidence.
   */
  inferenceAllowed?: false;
  /** Annex II "mandatory if": filled only when this classification criterion was met. */
  criterion?: MajorCriterionId;
}

export const isFactOnly = (f: { inferenceAllowed?: false }): boolean => f.inferenceAllowed === false;

/** Display order, official Annex I names and numbers of the initial notification (all ten are implemented). */
export const REPORT_FIELDS: ReadonlyArray<FieldInfo & { key: ReportFieldKey }> = [
  { key: 'incidentReferenceCode', label: 'Incident reference code assigned by the financial entity', annex: '2.1' },
  { key: 'detectedAt', label: 'Date and time of detection of the major ICT-related incident', annex: '2.2' },
  { key: 'classifiedMajorAt', label: 'Date and time of classification of the ICT-related incident as major', annex: '2.3' },
  { key: 'description', label: 'Description of the major ICT-related incident', annex: '2.4' },
  { key: 'classificationCriteria', label: 'Classification criteria that triggered the incident report', annex: '2.5' },
  {
    key: 'geographicalSpread',
    label: 'Materiality thresholds for the classification criterion ‘Geographical spread’',
    annex: '2.6',
    criterion: 'geographical-spread',
  },
  { key: 'discovery', label: 'Discovery of the major ICT-related incident', annex: '2.7' },
  {
    key: 'originatesFromThirdParty',
    label: 'Indication whether the major ICT-related incident originates from a third-party provider or another financial entity',
    annex: '2.8',
  },
  { key: 'bcpActivated', label: 'Activation of business continuity plan, if activated', annex: '2.9', inferenceAllowed: false },
  { key: 'otherInformation', label: 'Other relevant information', annex: '2.10' },
];

export const NOT_IN_MVP_TEXT = 'Not assessed (outside MVP scope)';

/** Annex I "Content of the intermediate report", 3.1-3.35; `key` is set for the MVP fields. */
export interface AnnexEntry {
  annex: string;
  /** Official Annex I name. */
  label: string;
  /** Field type from Annex II. */
  type: string;
  key?: IntermediateFieldKey;
  /** false: fact-only (see FieldInfo). */
  inferenceAllowed?: false;
  /** Classification criterion the field depends on (see FieldInfo). */
  criterion?: MajorCriterionId;
}

export const INTERMEDIATE_ANNEX: ReadonlyArray<AnnexEntry> = [
  { annex: '3.1', key: 'competentAuthorityReference', label: 'Incident reference code provided by the competent authority', type: 'Alphanumeric' },
  { annex: '3.2', key: 'occurredAt', label: 'Date and time of occurrence of the major ICT-related incident', type: 'ISO 8601 UTC' },
  { annex: '3.3', key: 'recoveredAt', label: 'Date and time when services, activities or operations have been recovered', type: 'ISO 8601 UTC' },
  { annex: '3.4', key: 'clientsAffected', label: 'Number of clients affected', type: 'Numerical integer', inferenceAllowed: false },
  { annex: '3.5', key: 'clientsAffectedPercent', label: 'Percentage of clients affected', type: 'Percentage', inferenceAllowed: false },
  { annex: '3.6', label: 'Number of financial counterparts affected', type: 'Numerical integer', inferenceAllowed: false },
  { annex: '3.7', label: 'Percentage of financial counterparts affected', type: 'Percentage', inferenceAllowed: false },
  { annex: '3.8', label: 'Impact on relevant clients or financial counterparts', type: 'Boolean', inferenceAllowed: false },
  { annex: '3.9', key: 'transactionsAffected', label: 'Number of affected transactions', type: 'Numerical integer', inferenceAllowed: false },
  { annex: '3.10', key: 'transactionsAffectedPercent', label: 'Percentage of affected transactions', type: 'Percentage', inferenceAllowed: false },
  { annex: '3.11', key: 'transactionsValue', label: 'Value of affected transactions', type: 'Monetary', inferenceAllowed: false },
  {
    annex: '3.12',
    label: 'Information on whether the numbers are actual or estimates, or whether there has not been any impact',
    type: 'Choice (multiple)',
  },
  { annex: '3.13', label: 'Reputational impact', type: 'Choice (multiple)', inferenceAllowed: false, criterion: 'reputational-impact' },
  { annex: '3.14', label: 'Contextual information about the reputational impact', type: 'Alphanumeric', criterion: 'reputational-impact' },
  { annex: '3.15', key: 'duration', label: 'Duration of the major ICT-related incident', type: 'DD:HH:MM' },
  { annex: '3.16', key: 'serviceDowntime', label: 'Service downtime', type: 'DD:HH:MM' },
  {
    annex: '3.17',
    label: 'Information on whether the numbers for duration and service downtime are actual or estimates',
    type: 'Choice',
  },
  { annex: '3.18', key: 'memberStateImpactTypes', label: 'Types of impact in the Member States', type: 'Choice (multiple)', inferenceAllowed: false, criterion: 'geographical-spread' },
  {
    annex: '3.19',
    key: 'memberStateImpactDescription',
    label: 'Description of how the major ICT-related incident has an impact in other Member States',
    type: 'Alphanumeric',
    criterion: 'geographical-spread',
  },
  {
    annex: '3.20',
    key: 'dataLosses',
    label: 'Materiality thresholds for the classification criterion ‘Data losses’',
    type: 'Choice (multiple)',
    inferenceAllowed: false,
    criterion: 'data-losses',
  },
  { annex: '3.21', label: 'Description of the data losses', type: 'Alphanumeric' },
  { annex: '3.22', key: 'criticalServicesAffected', label: 'Classification criterion ‘Critical services affected’', type: 'Alphanumeric' },
  { annex: '3.23', key: 'incidentTypes', label: 'Type of the major ICT-related incident', type: 'Choice (multiple)' },
  { annex: '3.24', label: 'Other types of incidents', type: 'Alphanumeric' },
  { annex: '3.25', label: 'Threats and techniques used by the threat actor', type: 'Choice (multiple)' },
  { annex: '3.26', label: 'Other types of techniques', type: 'Alphanumeric' },
  { annex: '3.27', label: 'Information about affected functional areas and business processes', type: 'Alphanumeric' },
  { annex: '3.28', label: 'Affected infrastructure components supporting business processes', type: 'Choice' },
  { annex: '3.29', label: 'Information about affected infrastructure components supporting business processes', type: 'Alphanumeric' },
  { annex: '3.30', label: 'Impact on the financial interest of clients', type: 'Choice', inferenceAllowed: false },
  { annex: '3.31', key: 'otherAuthoritiesReported', label: 'Reporting to other authorities', type: 'Choice (multiple)', inferenceAllowed: false },
  { annex: '3.32', label: 'Specification of ‘other’ authorities', type: 'Alphanumeric' },
  { annex: '3.33', label: 'Temporary actions/measures taken or planned to be taken to recover from the incident', type: 'Boolean', inferenceAllowed: false },
  {
    annex: '3.34',
    key: 'temporaryActionsDescription',
    label: 'Description of any temporary actions and measures taken or planned to be taken to recover from the incident',
    type: 'Alphanumeric',
    inferenceAllowed: false,
  },
  { annex: '3.35', label: 'Indicators of compromise', type: 'Alphanumeric' },
];

/** The implemented (MVP) intermediate fields, in Annex I order. */
export const INTERMEDIATE_FIELDS: ReadonlyArray<FieldInfo & { key: IntermediateFieldKey }> = INTERMEDIATE_ANNEX.flatMap((e) =>
  e.key
    ? [
        {
          key: e.key,
          label: e.label,
          annex: e.annex,
          ...(e.inferenceAllowed === false ? { inferenceAllowed: false as const } : {}),
          ...(e.criterion ? { criterion: e.criterion } : {}),
        },
      ]
    : [],
);

/** 2.7 Discovery of the major ICT-related incident: Annex II choices, verbatim. */
export const DISCOVERY_CHOICES = [
  'IT Security',
  'staff',
  'internal audit',
  'external audit',
  'clients',
  'financial counterparts',
  'third-party provider',
  'attacker',
  'monitoring systems',
  'authority/agency/ law enforcement body',
  'other',
] as const;

/** A field's value for display and comparison: "other: {description}" when the choice "other" is specified. */
export const valueWithSpecification = (f: ReportField<unknown>): unknown =>
  f.otherSpecification !== undefined ? `${String(f.value)}: ${f.otherSpecification}` : f.value;

/** ISO 3166-1 alpha-2 code lists are shown "DE, FR"; anything else (older free text) as before, "; "-separated. */
export const isCountryCodeList = (v: unknown[]): boolean => v.every((x) => typeof x === 'string' && /^[A-Z]{2}$/.test(x));

/** Official choice values (Annex II) of the MVP choice fields. */
export const MEMBER_STATE_IMPACT_TYPES = [
  'clients',
  'financial counterparts',
  'branch of the financial entity',
  'financial entities within the group carrying out activities in the respective Member State',
  'financial market infrastructure',
  'third-party providers that may be common to other financial entities',
] as const;
export const DATA_LOSS_TYPES = ['availability', 'authenticity', 'integrity', 'confidentiality'] as const;
export const INCIDENT_TYPES = [
  'Cybersecurity-related',
  'Process failure',
  'System failure',
  'External event',
  'Payment-related',
  'Other (please specify)',
] as const;
export const OTHER_AUTHORITIES = [
  'Police/Law Enforcement',
  'CSIRT',
  'Data Protection Authority',
  'National Cybersecurity Agency',
  'None',
  'Other (please specify)',
] as const;

/** Implemented fields of a report kind, in Annex I order. */
export const fieldsFor = (kind: ReportKind): ReadonlyArray<FieldInfo> =>
  kind === 'intermediate' ? INTERMEDIATE_FIELDS : REPORT_FIELDS;

/** A field of a body by key (the key comes from fieldsFor(body.kind)). */
export const fieldOf = (body: ReportBody, key: string): ReportField<unknown> =>
  (body as unknown as Record<string, ReportField<unknown>>)[key];

/** Report fields stored as ISO timestamps (shown formatted). */
export const TIME_FIELD_KEYS: ReadonlySet<string> = new Set(['detectedAt', 'classifiedMajorAt', 'occurredAt', 'recoveredAt']);

// ---------------------------------------------------------------------------
// Backend-set fields and version labels (display only)
// ---------------------------------------------------------------------------

/** Initial notification fields the backend sets from the regulatory case (2.1, 2.2, 2.3, 2.5). */
export const INITIAL_BACKEND_FIELDS = [
  'incidentReferenceCode',
  'detectedAt',
  'classifiedMajorAt',
  'classificationCriteria',
] as const satisfies ReadonlyArray<ReportFieldKey>;

/** Intermediate report fields the backend sets: 3.1 from the initial submission, 3.15 computed. */
export const INTERMEDIATE_BACKEND_FIELD_KEYS = ['competentAuthorityReference', 'duration'] as const satisfies ReadonlyArray<IntermediateFieldKey>;

/** versionId -> kind of every report version of a case. */
export type VersionKinds = Readonly<Record<string, ReportKind>>;

const versionNumber = (versionId: string): number => Number(/^v(\d+)$/.exec(versionId)?.[1] ?? NaN);

/**
 * The version's number among the versions of its own kind (v1, v2... per kind).
 * The stored versionId (one counter per case) and the hashes are unchanged.
 */
export function kindVersionNumber(versionId: string, kind: ReportKind, kinds: VersionKinds): number {
  const all = { ...kinds, [versionId]: kind };
  const n = versionNumber(versionId);
  return Object.entries(all).filter(([id, k]) => k === kind && versionNumber(id) <= n).length;
}

/** "Initial notification v2", "Intermediate report v1". */
export function versionLabel(v: { versionId: string; kind: ReportKind }, kinds: VersionKinds): string {
  const label = REPORT_KIND_LABEL[v.kind];
  return `${label[0].toUpperCase()}${label.slice(1)} v${kindVersionNumber(v.versionId, v.kind, kinds)}`;
}

/**
 * Where a backend-set field comes from, shown instead of evidence ids; null for
 * fields the agent fills. 3.1 cites the submission record ("submission:v2").
 */
export function backendSourceText(kind: ReportKind, key: string, field: ReportField<unknown>, kinds: VersionKinds): string | null {
  if (kind === 'initial') {
    return (INITIAL_BACKEND_FIELDS as ReadonlyArray<string>).includes(key) ? 'Source: regulatory case record' : null;
  }
  if (key === 'duration') return 'Computed: recovery − occurrence';
  if (key === 'competentAuthorityReference') {
    const submitted = field.evidenceIds.map((id) => /^submission:(v\d+)$/.exec(id)?.[1]).find(Boolean);
    return submitted ? `Source: submission v${kindVersionNumber(submitted, 'initial', kinds)}` : 'Source: submission record';
  }
  return null;
}

/** Fields stored as DD:HH:MM (3.15, 3.16). */
export const DURATION_FIELD_KEYS: ReadonlySet<string> = new Set(['duration', 'serviceDowntime']);

/** "00:01:38" -> "1 h 38 min (00:01:38)"; zero parts are left out; any other text is returned as it is. */
export function durationText(ddhhmm: string): string {
  const m = /^(\d{2,}):(\d{2}):(\d{2})$/.exec(ddhhmm);
  if (!m) return ddhhmm;
  const [d, h, min] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const parts = [d ? `${d} d` : '', h ? `${h} h` : '', min ? `${min} min` : ''].filter(Boolean);
  return `${parts.length ? parts.join(' ') : '0 min'} (${ddhhmm})`;
}

/** Panel text for a not-applicable field. */
export const NOT_APPLICABLE_TEXT = 'Not applicable (criterion not met)';

/** Fields of a kind whose classification criterion is not among the case's criteria. */
export const notApplicableFields = (kind: ReportKind, criteria: ReadonlyArray<string>): FieldInfo[] =>
  fieldsFor(kind).filter((f) => f.criterion !== undefined && !criteria.includes(f.criterion));

/**
 * Whom to ask about an unknown field (the whom-to-ask table of the agent
 * prompt, rovo/prompts/dora-reporting-officer.txt; kept equal by a unit test).
 */
export const ASK_WHOM: Readonly<Record<string, string>> = {
  '2.8': 'vendor manager',
  '2.9': 'business continuity manager',
  '3.4': 'Business Analyst',
  '3.5': 'payments service owner',
  '3.9': 'payments service owner',
  '3.10': 'payments service owner',
  '3.11': 'finance',
  '3.18': 'payments service owner',
  '3.19': 'payments service owner',
  '3.20': 'information security officer',
  '3.31': 'Regulatory Reporting Lead',
};
export const ASK_WHOM_DEFAULT = 'the service owner';
export const askWhom = (annex: string): string => ASK_WHOM[annex] ?? ASK_WHOM_DEFAULT;
