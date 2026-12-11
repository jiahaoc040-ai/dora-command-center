/**
 * NovaBank demo scenario: content and the pure parts of "Load NovaBank demo
 * scenario" (timeline relative to now, issue type choice, Jira and Confluence
 * payloads). The resolver only sends these.
 *
 * The texts are those of NBOPS-1, PAY-1/2/3 and the three PAYENG Confluence
 * pages, word for word, except that every clock time is generated from the
 * load time (see demoTimeline) instead of the original 09:12 / 09:15 / 09:25 /
 * 09:40 / 11:27 UTC, and written with its date ("YYYY-MM-DD HH:MM UTC") so the
 * occurrence and recovery times (Annex I 3.2 / 3.3) can be read as verified.
 */
import type { MajorCriterionId } from './regulatoryCase';

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

/** Minutes before "now" for each timeline event (original time in the comment). */
export const DEMO_OFFSETS_MIN = {
  start: 108, // 09:12 service unavailable
  alert: 105, // 09:15 alert received
  poolExhausted: 95, // 09:25 DB pool exhausted
  declaredMajor: 80, // 09:40 classified as major
  rollbackDone: 10, // 11:27 rollback done, service recovered
} as const;

export interface DemoTimeline {
  startAt: Date;
  alertAt: Date;
  poolExhaustedAt: Date;
  declaredMajorAt: Date;
  rollbackDoneAt: Date;
}

/**
 * Event times relative to now, truncated to the minute so the times
 * in the texts and the stored awarenessAt / classifiedMajorAt agree.
 */
export function demoTimeline(now: Date): DemoTimeline {
  const base = Math.floor(now.getTime() / 60_000) * 60_000;
  const at = (min: number) => new Date(base - min * 60_000);
  return {
    startAt: at(DEMO_OFFSETS_MIN.start),
    alertAt: at(DEMO_OFFSETS_MIN.alert),
    poolExhaustedAt: at(DEMO_OFFSETS_MIN.poolExhausted),
    declaredMajorAt: at(DEMO_OFFSETS_MIN.declaredMajor),
    rollbackDoneAt: at(DEMO_OFFSETS_MIN.rollbackDone),
  };
}

/** "HH:MM UTC" */
export const hhmmUtc = (d: Date): string => `${d.toISOString().slice(11, 16)} UTC`;

/** "YYYY-MM-DD HH:MM UTC", the form of every time in the scenario texts. */
export const dateTimeUtc = (d: Date): string => `${d.toISOString().slice(0, 10)} ${hhmmUtc(d)}`;

/** The time placeholders used in the texts. */
function times(t: DemoTimeline) {
  return {
    start: dateTimeUtc(t.startAt),
    alert: dateTimeUtc(t.alertAt),
    pool: dateTimeUtc(t.poolExhaustedAt),
    classified: dateTimeUtc(t.declaredMajorAt),
    recovered: dateTimeUtc(t.rollbackDoneAt),
  };
}

// ---------------------------------------------------------------------------
// Jira content (NBOPS-1, PAY-1/2/3)
// ---------------------------------------------------------------------------

/**
 * Issue text: paragraphs separated by blank lines; a paragraph starting with
 * "## " is a heading (see adfDoc).
 */
export interface DemoIssueText {
  summary: string;
  description: string;
}

/** NBOPS-1 */
export function demoIncident(t: DemoTimeline): DemoIssueText {
  const x = times(t);
  return {
    summary: 'SEPA Instant Payments unavailable – payment-gateway timeouts',
    description: [
      '## Summary',
      `SEPA Instant Payments became unavailable from ${x.start}. The incident was classified as a Major ICT-related incident at ${x.classified} and the service recovered at ${x.recovered}.`,
      '## Start time',
      `${x.start}.`,
      '## Affected service',
      'SEPA Instant Payments (payment-gateway).',
      '## Symptoms',
      'Customers and internal channels observed payment-gateway timeouts and a rapidly rising error rate for SEPA Instant Payments. The impact affected customers in Germany, France, the Netherlands, Spain and Italy.',
      '## Impact',
      'Approximately 48,000 instant transfers failed or were delayed. SEPA Instant Payments is a critical function for NovaBank, and the disruption affected customers across five European markets.',
      '## Classification',
      `A Major ICT-related incident was declared at ${x.classified}. Regulatory notification assessment and customer communications were initiated following classification.`,
      '## Resolution',
      `Investigation identified exhaustion of the payment-gateway database connection pool. A pull request merged the previous day had changed the payment-gateway DB connection pool maximum from 200 to 20. The configuration was rolled back to maxPoolSize 200, the error rate returned to normal, and SEPA Instant Payments recovered at ${x.recovered}. Reconciliation of failed and delayed transfers followed recovery.`,
    ].join('\n\n'),
  };
}

/** Timeline comments on NBOPS-1, oldest first. */
export function demoComments(t: DemoTimeline): string[] {
  const x = times(t);
  return [
    `${x.alert} — Alert received: SEPA Instant Payments error rate and payment-gateway timeout alerts firing. Initial triage started; customer impact suspected across multiple markets.`,
    `${x.pool} — Investigation update: payment-gateway database connection pool exhausted. Requests are queueing for connections and timing out; database itself is healthy with low CPU.`,
    `${x.classified} — Incident Commander has classified this as a Major ICT-related incident. SEPA Instant Payments is a critical function; regulatory notification assessment and customer communications are under way.`,
    `${x.recovered} — Rollback completed: payment-gateway DB connection pool restored to 200. Error rate returned to normal and SEPA Instant Payments recovered. Reconciliation of failed and delayed transfers is in progress.`,
  ];
}

export interface DemoLinkedIssue extends DemoIssueText {
  /** Transition to a Done-category status after creation (PAY-1, PAY-2); PAY-3 stays in To Do. */
  done: boolean;
}

/** PAY-1, PAY-2, PAY-3, in that order. */
export function demoLinkedIssues(t: DemoTimeline): DemoLinkedIssue[] {
  const x = times(t);
  return [
    {
      summary: 'Tune payment-gateway DB connection pool for cost optimization',
      description: [
        '## Summary',
        'Reduce the payment-gateway database connection pool maxPoolSize from 200 to 20 to cut RDS cost.',
        '## Rationale',
        'Connection usage analysis suggested that peak concurrency was well below the configured maximum, and a smaller pool was expected to reduce database connection overhead and RDS cost without affecting SEPA Instant Payments processing.',
        '## Outcome',
        `The change was merged the day before the SEPA Instant Payments outage. The assumed peak concurrency proved incorrect: under production load the reduced pool was exhausted, requests queued for connections and timed out, and SEPA Instant Payments became unavailable from ${x.start}. See the linked incident NBOPS-1 for impact and recovery.`,
      ].join('\n\n'),
      done: true,
    },
    {
      summary: 'Rollback connection pool config to 200',
      description: [
        '## Summary',
        'Emergency rollback of the payment-gateway database connection pool configuration from maxPoolSize 20 to maxPoolSize 200 during the SEPA Instant Payments incident (NBOPS-1).',
        '## Action taken',
        'Restored maxPoolSize to 200 in the payment-gateway configuration and deployed the change. Monitored connection pool utilisation, waiting requests, error rate and payment-gateway latency during deployment.',
        '## Outcome',
        `Rollback completed and SEPA Instant Payments recovered at ${x.recovered}. Error rate returned to normal. Reconciliation of failed and delayed transfers continued after recovery.`,
      ].join('\n\n'),
      done: true,
    },
    {
      summary: 'Add load test gate for DB pool config changes',
      description: [
        '## Summary',
        'Add a load test gate for payment-gateway database connection pool configuration changes before they can be merged to production.',
        '## Background',
        'A reduction of maxPoolSize from 200 to 20 was merged without load testing at production peak concurrency. Under production load the pool was exhausted, causing the SEPA Instant Payments outage in NBOPS-1.',
        '## Scope',
        'Require load testing for DB connection pool configuration changes, including pool saturation, waiting requests, error rate and SEPA Instant Payments latency at peak concurrency. Block merges that do not meet the agreed thresholds.',
        '## Acceptance criteria',
        'The gate runs automatically for relevant configuration changes, reports pool and latency metrics, and prevents merge when thresholds are breached.',
      ].join('\n\n'),
      done: false,
    },
  ];
}

/** Recorded on the auto-opened case. */
export const DEMO_CLASSIFICATION: { criteria: MajorCriterionId[]; rationale: string } = {
  criteria: ['clients-transactions', 'geographical-spread', 'critical-services'],
  rationale:
    'Demo scenario: SEPA Instant Payments, a critical function, is unavailable; approximately 48,000 instant transfers failed or were delayed across Germany, France, the Netherlands, Spain and Italy.',
};

// ---------------------------------------------------------------------------
// Confluence content (PAYENG pages), storage format
// ---------------------------------------------------------------------------

export interface DemoPage {
  title: string;
  /** Confluence storage format (XHTML). */
  storage: string;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const h2 = (s: string) => `<h2>${esc(s)}</h2>`;
const p = (s: string) => `<p>${esc(s)}</p>`;
const ul = (items: string[]) => `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
const ol = (items: string[]) => `<ol>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ol>`;
const table = (head: string[], rows: string[][]) =>
  `<table><tbody><tr>${head.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;

export function demoPages(t: DemoTimeline): DemoPage[] {
  const x = times(t);
  return [
    {
      title: 'Runbook: payment-gateway Degradation',
      storage: [
        h2('Purpose'),
        p('This runbook guides the response to degradation of payment-gateway, the service that processes SEPA Instant Payments. It covers recognition, diagnosis, rollback of database connection pool configuration, verification, reconciliation and escalation.'),
        h2('Symptoms'),
        ul([
          'SEPA Instant Payments error rate rises sharply and instant transfers fail or are delayed.',
          'payment-gateway request timeouts increase across customer channels.',
          'Database connection pool utilisation is at or near maximum, with requests queueing for connections.',
          'Database CPU and storage remain healthy, indicating the bottleneck is connection availability rather than database capacity.',
        ]),
        h2('Diagnosis'),
        ol([
          'Check pool metrics: active connections, idle connections, waiting requests, connection acquisition time and timeout rate for payment-gateway.',
          'Check database health: CPU, memory, active sessions, locks, replication lag and slow queries. Low database CPU with a saturated pool points to pool sizing or connection leakage.',
          'Review recent config changes and merges, especially changes to config/database.yaml and maxPoolSize, and any deployment in the preceding 24 hours.',
          'Check dependencies: core banking ledger, SEPA clearing connectivity, fraud screening, sanctions screening and notification service, to confirm whether degradation is isolated to payment-gateway.',
          'Correlate the start of degradation with deployment and configuration change timestamps.',
        ]),
        h2('Rollback'),
        ol([
          'Restore maxPoolSize to 200 in config/database.yaml.',
          'Deploy the corrected configuration through the emergency change process and record the change against the incident.',
          'Verify recovery: pool utilisation and waiting requests return to normal, timeouts stop, SEPA Instant Payments error rate returns to baseline and successful transfers resume.',
          'Reconcile failed and delayed transfers, confirm final status for affected payments and complete customer remediation where required.',
          'Keep enhanced monitoring in place until peak traffic has passed without recurrence.',
        ]),
        h2('Escalation contacts'),
        ul([
          'Incident Commander: Lena Hoffmann — role channel #incident-command',
          'Payments Platform Lead: Markus Weber — role channel #payments-platform-oncall',
          'Database Engineering Lead: Priya Nair — role channel #database-engineering-oncall',
          'Regulatory Reporting Lead: Sofia Rossi — role channel #regulatory-reporting',
        ]),
        p('Escalate to the Incident Commander immediately when SEPA Instant Payments is unavailable, when customer impact spans multiple markets, or when classification as a Major ICT-related incident is being assessed.'),
      ].join(''),
    },
    {
      title: 'Service Overview: SEPA Instant Payments',
      storage: [
        h2('Service summary'),
        p('SEPA Instant Payments is a critical function for NovaBank. It enables customers to send and receive euro instant credit transfers in seconds, 24 hours a day, across participating European markets.'),
        h2('Architecture and dependencies'),
        ul([
          'payment-gateway: accepts payment instructions from customer channels, validates requests and coordinates processing.',
          'Core banking ledger: reserves funds, posts debit and credit entries and maintains account balances.',
          'SEPA clearing connectivity: submits and receives instant payment messages through the clearing mechanism.',
          'Fraud screening and sanctions screening: checks payment instructions before release.',
          'Notification service: sends customer confirmations and status updates.',
          'payment-gateway database: stores payment state, idempotency records and processing metadata; accessed through a database connection pool configured in config/database.yaml.',
        ]),
        h2('Key configuration'),
        ul([
          'config/database.yaml contains the payment-gateway database connection pool settings, including maxPoolSize.',
          'The production maxPoolSize baseline is 200.',
          'Changes to connection pool settings must be load tested at production peak concurrency before merge.',
        ]),
        h2('Operational notes'),
        ul([
          'Monitor SEPA Instant Payments success rate, payment-gateway latency, timeout rate, pool active and idle connections, waiting requests and connection acquisition time.',
          'Saturation of the database connection pool causes requests to queue and time out even when the database itself is healthy.',
          'For degradation response, follow Runbook: payment-gateway Degradation.',
          'Escalate promptly to the Incident Commander when the service is unavailable or customer impact spans multiple markets.',
        ]),
      ].join(''),
    },
    {
      title: 'ICT Incident Classification Policy (DORA)',
      storage: [
        h2('Purpose'),
        p('This policy sets out how NovaBank classifies ICT-related incidents under the Digital Operational Resilience Act (DORA), including the criteria used to determine whether an incident is major and requires regulatory notification.'),
        h2('Classification criteria'),
        p('Each incident is assessed against the following criteria:'),
        ul([
          'Clients affected: number and proportion of clients and transactions affected, including whether a critical function is unavailable.',
          'Duration: length of service disruption or degradation, measured from detection to recovery.',
          'Geographical spread: number of markets and countries affected.',
          'Data loss: any loss, corruption or unavailability of data, including payment records.',
          'Economic impact: direct costs, remediation costs, compensation and lost revenue.',
          'Reputational impact: customer complaints, media attention, regulatory scrutiny and loss of confidence.',
        ]),
        h2('Major incident threshold guidance'),
        p(`An incident is classified as major where a critical function is unavailable or materially degraded and impact is significant across one or more criteria. As guidance, unavailability of SEPA Instant Payments affecting tens of thousands of transfers, spanning multiple markets and lasting more than one hour, is classified as a Major ICT-related incident. For example, an outage from ${x.start} to ${x.recovered} affecting approximately 48,000 instant transfers across Germany, France, Netherlands, Spain and Italy meets the major incident threshold. Classification is made by the Incident Commander with Regulatory Reporting, and does not wait for full root cause analysis or final impact figures.`),
        h2('Assessment table'),
        p('The table below summarises how each criterion is assessed for major incident classification.'),
        table(
          ['Criterion', 'Assessment', 'Indicator'],
          [
            ['Clients', 'Count', 'High'],
            ['Duration', 'Hours', 'Long'],
            ['Geography', 'Markets', 'Wide'],
            ['Data', 'Loss', 'Any'],
            ['Economic', 'Cost', 'High'],
            ['Reputation', 'Trust', 'High'],
          ],
        ),
      ].join(''),
    },
  ];
}

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export interface IssueTypeMeta {
  id: string;
  /** Translated into the user's language (e.g. 事件 for Incident in a Chinese UI). */
  name: string;
  /** Name in English, independent of the UI language, when Jira returns it. */
  untranslatedName?: string;
  subtask?: boolean;
}

/** Issue type name for matching: without a leading "[System] ", trimmed, lower case. */
export const normalizeTypeName = (name: string | undefined): string =>
  (name ?? '').trim().replace(/^\[system\]\s*/i, '').trim().toLowerCase();

/**
 * First non-subtask type matching the preferences in order, comparing the
 * normalized untranslatedName first (not affected by the UI language), then the
 * normalized name. Matches are exact, so "Post-incident review" never matches
 * "incident". Without a match: the first non-subtask type, unless
 * fallbackToFirst is false (then null).
 */
export function pickIssueType(types: IssueTypeMeta[], preferred: string[], fallbackToFirst = true): IssueTypeMeta | null {
  const usable = types.filter((t) => !t.subtask);
  for (const name of preferred) {
    const want = name.toLowerCase();
    const match =
      usable.find((t) => normalizeTypeName(t.untranslatedName) === want) ??
      usable.find((t) => normalizeTypeName(t.name) === want);
    if (match) return match;
  }
  return fallbackToFirst ? (usable[0] ?? null) : null;
}

/**
 * Adds untranslatedName from GET /rest/api/3/issuetype to the project's create
 * metadata types (matched by id) where the create metadata lacks it.
 */
export function withUntranslatedNames(
  types: IssueTypeMeta[],
  all: Array<{ id?: string; untranslatedName?: string }>,
): IssueTypeMeta[] {
  const byId = new Map(all.filter((t) => t.id && t.untranslatedName).map((t) => [t.id!, t.untranslatedName!]));
  return types.map((t) => (t.untranslatedName || !byId.has(t.id) ? t : { ...t, untranslatedName: byId.get(t.id) }));
}

/** Main incident: Incident, then Security incident, then Task; never any other type. */
export const MAIN_TYPE_PREFERENCE = ['incident', 'security incident', 'task'];
/** pickIssueType options for the main incident: no fallback to an arbitrary type. */
export const pickMainIssueType = (types: IssueTypeMeta[]): IssueTypeMeta | null =>
  pickIssueType(types, MAIN_TYPE_PREFERENCE, false);
export const LINKED_TYPE_PREFERENCE = ['Task', 'Problem', 'Bug'];

/** Plain text as an ADF document: paragraphs separated by blank lines; "## X" is a level-2 heading. */
export function adfDoc(text: string): unknown {
  return {
    type: 'doc',
    version: 1,
    content: text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) =>
        p.startsWith('## ')
          ? { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: p.slice(3).trim() }] }
          : { type: 'paragraph', content: [{ type: 'text', text: p }] },
      ),
  };
}

/** Fields of the main incident; priority (NBOPS-1 is Highest) only when its id is known. */
export function demoIncidentFields(projectKey: string, mainTypeId: string, t: DemoTimeline, priorityId?: string | null) {
  const text = demoIncident(t);
  return {
    project: { key: projectKey },
    issuetype: { id: mainTypeId },
    summary: text.summary,
    description: adfDoc(text.description),
    ...(priorityId ? { priority: { id: priorityId } } : {}),
  };
}

/** Body of POST /rest/api/3/issue/bulk: the main incident first, then the linked issues (PAY-1, PAY-2, PAY-3). */
export function demoIssueUpdates(
  projectKey: string,
  mainTypeId: string,
  linkedTypeId: string,
  t: DemoTimeline,
  priorityId?: string | null,
) {
  const issue = (text: DemoIssueText) => ({
    fields: { project: { key: projectKey }, issuetype: { id: linkedTypeId }, summary: text.summary, description: adfDoc(text.description) },
  });
  return {
    issueUpdates: [{ fields: demoIncidentFields(projectKey, mainTypeId, t, priorityId) }, ...demoLinkedIssues(t).map(issue)],
  };
}

/** Priority of the demo incident (as NBOPS-1). */
export const DEMO_PRIORITY_NAME = 'Highest';

/** Id of the priority with that name (case-insensitive) from GET /rest/api/3/priority, if any. */
export function findPriorityId(priorities: Array<{ id?: string; name?: string }>, name: string): string | null {
  const match = priorities.find((pr) => pr.id && pr.name?.trim().toLowerCase() === name.toLowerCase());
  return match?.id ?? null;
}

/** Whether a bulk-create element error is about the priority field (e.g. not on the create screen). */
export function isPriorityFieldError(e: { elementErrors?: { errors?: Record<string, string> } } | undefined): boolean {
  return !!e?.elementErrors?.errors && Object.prototype.hasOwnProperty.call(e.elementErrors.errors, 'priority');
}

/** The key the related issues' texts use for the incident in the original dataset. */
export const ORIGINAL_INCIDENT_KEY = 'NBOPS-1';

/**
 * A related issue's description with the original incident key replaced by the
 * key of the incident just created, or null when nothing would change.
 */
export function descriptionWithIncidentKey(issue: DemoIssueText, incidentKey: string): unknown | null {
  if (incidentKey === ORIGINAL_INCIDENT_KEY || !issue.description.includes(ORIGINAL_INCIDENT_KEY)) return null;
  return adfDoc(issue.description.split(ORIGINAL_INCIDENT_KEY).join(incidentKey));
}

/**
 * Element numbers of the bulk request that were created, in request order
 * (Jira returns the created issues in that order and reports failures by
 * failedElementNumber).
 */
export function createdElementNumbers(total: number, failed: Array<number | undefined>): number[] {
  const failedSet = new Set(failed.filter((n): n is number => typeof n === 'number'));
  return Array.from({ length: total }, (_, i) => i).filter((i) => !failedSet.has(i));
}

/** The transition to take to a Done-category status, if the workflow offers one. */
export function doneTransition(
  transitions: Array<{ id?: string; isAvailable?: boolean; to?: { statusCategory?: { key?: string } } }>,
): string | null {
  const t = transitions.find((tr) => tr.id && tr.isAvailable !== false && tr.to?.statusCategory?.key === 'done');
  return t?.id ?? null;
}

/** KVS key of the demo incident created in a project (duplicate guard). */
export const demoKey = (projectKey: string): string => `demo:${projectKey}`;

export interface DemoRecord {
  issueKey: string;
  createdAt: string;
  createdBy: string;
}

// ---------------------------------------------------------------------------
// Demo pages: label and update
// ---------------------------------------------------------------------------

/** Label on pages created by the demo; only labelled pages are updated on a later load. */
export const DEMO_PAGE_LABEL = 'dora-demo';

/** Body of POST /wiki/rest/api/content/{id}/label (Confluence REST v1, LabelCreateArray). */
export const demoLabelBody = (): Array<{ prefix: string; name: string }> => [{ prefix: 'global', name: DEMO_PAGE_LABEL }];

/** Whether GET /wiki/api/v2/pages/{id}/labels lists the demo label. */
export const hasDemoLabel = (labels: Array<{ name?: string }>): boolean => labels.some((l) => l.name === DEMO_PAGE_LABEL);

/** Body of PUT /wiki/api/v2/pages/{id}: the page's new content as the next version. */
export function demoPageUpdateBody(id: string, page: DemoPage, currentVersion: number) {
  return {
    id,
    status: 'current',
    title: page.title,
    body: { representation: 'storage', value: page.storage },
    version: { number: currentVersion + 1, message: 'NovaBank demo scenario loaded again' },
  };
}
