/**
 * NovaBank demo scenario: content and the pure parts of "Load NovaBank demo
 * scenario" (timeline relative to now, issue type choice, Jira and Confluence
 * payloads). The resolver only sends these.
 *
 * The texts mirror the NovaBank dataset (NBOPS-1, PAY-1/2/3 and the three
 * Confluence pages). To keep the demo identical to the site, replace the
 * strings in DEMO_INCIDENT / DEMO_LINKED_ISSUES / DEMO_PAGES with the site's text.
 */
import type { MajorCriterionId } from './regulatoryCase';

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

/** Minutes before "now" for each timeline event. */
export const DEMO_OFFSETS_MIN = { alert: 105, poolExhausted: 95, declaredMajor: 80, rollbackDone: 10 } as const;

export interface DemoTimeline {
  alertAt: Date;
  poolExhaustedAt: Date;
  declaredMajorAt: Date;
  rollbackDoneAt: Date;
}

/**
 * Event times relative to now, truncated to the minute so the "HH:MM UTC"
 * in the comments and the stored awarenessAt / classifiedMajorAt agree.
 */
export function demoTimeline(now: Date): DemoTimeline {
  const base = Math.floor(now.getTime() / 60_000) * 60_000;
  const at = (min: number) => new Date(base - min * 60_000);
  return {
    alertAt: at(DEMO_OFFSETS_MIN.alert),
    poolExhaustedAt: at(DEMO_OFFSETS_MIN.poolExhausted),
    declaredMajorAt: at(DEMO_OFFSETS_MIN.declaredMajor),
    rollbackDoneAt: at(DEMO_OFFSETS_MIN.rollbackDone),
  };
}

/** "HH:MM UTC" */
export const hhmmUtc = (d: Date): string => `${d.toISOString().slice(11, 16)} UTC`;

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

export const DEMO_INCIDENT = {
  summary: 'Card payments failing: payment-gateway timeouts on SEPA and card authorisations',
  description: [
    'Customers cannot complete card payments at the point of sale or online, and outgoing SEPA Instant transfers are rejected.',
    'The payment-gateway returns HTTP 5xx and times out on card authorisation requests. All retail and business clients in DE, AT and NL are affected.',
    'Suspected cause: the SEPA DB connection pool is exhausted after the payment-gateway 4.18.0 release.',
  ].join('\n\n'),
};

export const DEMO_LINKED_ISSUES = [
  {
    summary: 'SEPA DB connection pool exhausted on payment-gateway',
    description: [
      'payment-gateway 4.18.0 opens a new DB connection per SEPA status poll and does not release it on timeout.',
      'The pool (max 200) is exhausted within 10 minutes of peak traffic; card authorisations share the pool and time out.',
    ].join('\n\n'),
  },
  {
    summary: 'Roll back payment-gateway release 4.18.0 to 4.17.3',
    description: [
      'Rollback plan: drain traffic to the secondary site, deploy 4.17.3, restart the connection pool, then restore traffic.',
      'Owner: payments platform on-call.',
    ].join('\n\n'),
  },
  {
    summary: 'Customer complaints: declined card payments at POS and online',
    description: [
      'Contact centre reports a spike of complaints about declined card payments and failed SEPA Instant transfers.',
      'Retail and business clients in DE, AT and NL; no reports from other Member States so far.',
    ].join('\n\n'),
  },
] as const;

/** Timeline comments on the main incident, oldest first. */
export function demoComments(t: DemoTimeline): string[] {
  return [
    `${hhmmUtc(t.alertAt)} — Monitoring alert: card authorisation error rate above 20% on payment-gateway; on-call paged.`,
    `${hhmmUtc(t.poolExhaustedAt)} — SEPA DB connection pool exhausted (200/200 connections in use); card authorisations and SEPA Instant transfers time out.`,
    `${hhmmUtc(t.declaredMajorAt)} — Incident commander declared a major ICT-related incident: critical payment services unavailable for all retail and business clients.`,
    `${hhmmUtc(t.rollbackDoneAt)} — Rollback of payment-gateway 4.18.0 to 4.17.3 completed; connection pool recovered, error rate back to normal. Monitoring continues.`,
  ];
}

/** Recorded on the auto-opened case. */
export const DEMO_CLASSIFICATION: { criteria: MajorCriterionId[]; rationale: string } = {
  criteria: ['clients-transactions', 'critical-services'],
  rationale:
    'Demo scenario: card payments and SEPA Instant transfers failed for all retail and business clients; critical payment services were unavailable.',
};

export interface DemoPage {
  title: string;
  /** Confluence storage format (XHTML). */
  storage: string;
}

export const DEMO_PAGES: DemoPage[] = [
  {
    title: 'Payment Gateway Runbook',
    storage: [
      '<h2>Symptoms</h2><p>Card authorisations time out, SEPA Instant transfers are rejected, payment-gateway returns HTTP 5xx.</p>',
      '<h2>Checks</h2><ol><li>Check the SEPA DB connection pool usage on the payment-gateway dashboard.</li>',
      '<li>Check the last payment-gateway deployment.</li></ol>',
      '<h2>Recovery</h2><ol><li>Drain traffic to the secondary site.</li><li>Roll back to the last good release.</li>',
      '<li>Restart the connection pool and restore traffic.</li></ol>',
    ].join(''),
  },
  {
    title: 'Payment Gateway Service Overview',
    storage: [
      '<h2>Service</h2><p>payment-gateway handles card authorisations and SEPA Instant transfers for retail and business clients in DE, AT and NL.</p>',
      '<h2>Dependencies</h2><p>SEPA DB (shared connection pool, max 200), card scheme connectors, fraud scoring.</p>',
      '<h2>Criticality</h2><p>Critical service supporting a critical function under DORA.</p>',
    ].join(''),
  },
  {
    title: 'ICT Incident Classification Policy',
    storage: [
      '<h2>Purpose</h2><p>How NovaBank classifies ICT-related incidents as major under DORA and Delegated Regulation (EU) 2024/1772.</p>',
      '<h2>Criteria</h2><ul><li>Clients, financial counterparts and transactions affected</li><li>Duration and service downtime</li>',
      '<li>Geographical spread</li><li>Data losses</li><li>Critical services affected</li><li>Economic impact</li></ul>',
      '<h2>Reporting</h2><p>Initial notification within 4 hours of classification and no later than 24 hours after awareness.</p>',
    ].join(''),
  },
];

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export interface IssueTypeMeta {
  id: string;
  name: string;
  subtask?: boolean;
}

/** First non-subtask type whose name matches the preferences (in order), else the first non-subtask type. */
export function pickIssueType(types: IssueTypeMeta[], preferred: string[]): IssueTypeMeta | null {
  const usable = types.filter((t) => !t.subtask);
  for (const name of preferred) {
    const match = usable.find((t) => t.name.trim().toLowerCase() === name.toLowerCase());
    if (match) return match;
  }
  return usable[0] ?? null;
}

export const MAIN_TYPE_PREFERENCE = ['Incident'];
export const LINKED_TYPE_PREFERENCE = ['Task', 'Problem', 'Bug'];

/** Plain text (paragraphs separated by blank lines) as an ADF document. */
export function adfDoc(text: string): unknown {
  return {
    type: 'doc',
    version: 1,
    content: text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] })),
  };
}

/** Body of POST /rest/api/3/issue/bulk: the main incident first, then the linked issues. */
export function demoIssueUpdates(projectKey: string, mainTypeId: string, linkedTypeId: string) {
  const issue = (typeId: string, summary: string, description: string) => ({
    fields: { project: { key: projectKey }, issuetype: { id: typeId }, summary, description: adfDoc(description) },
  });
  return {
    issueUpdates: [
      issue(mainTypeId, DEMO_INCIDENT.summary, DEMO_INCIDENT.description),
      ...DEMO_LINKED_ISSUES.map((l) => issue(linkedTypeId, l.summary, l.description)),
    ],
  };
}

/** KVS key of the demo incident created in a project (duplicate guard). */
export const demoKey = (projectKey: string): string => `demo:${projectKey}`;

export interface DemoRecord {
  issueKey: string;
  createdAt: string;
  createdBy: string;
}
