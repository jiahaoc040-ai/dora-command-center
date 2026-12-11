import { describe, expect, it } from 'vitest';
import { computeDeadlines } from './deadlines';
import {
  adfDoc,
  createdElementNumbers,
  demoIncidentFields,
  descriptionWithIncidentKey,
  findPriorityId,
  isPriorityFieldError,
  doneTransition,
  demoComments,
  demoIncident,
  demoIssueUpdates,
  demoKey,
  demoLinkedIssues,
  demoPages,
  demoTimeline,
  dateTimeUtc,
  hhmmUtc,
  LINKED_TYPE_PREFERENCE,
  MAIN_TYPE_PREFERENCE,
  normalizeTypeName,
  pickIssueType,
  pickMainIssueType,
  demoLabelBody,
  hasDemoLabel,
  demoPageUpdateBody,
  withUntranslatedNames,
} from './demoScenario';

const NOW = new Date('2026-12-10T12:00:37.500Z');

describe('demoTimeline', () => {
  it('places the events 108 / 105 / 95 / 80 / 10 minutes before now, on whole minutes', () => {
    const t = demoTimeline(NOW);
    expect(t.startAt.toISOString()).toBe('2026-12-10T10:12:00.000Z');
    expect(t.alertAt.toISOString()).toBe('2026-12-10T10:15:00.000Z');
    expect(t.poolExhaustedAt.toISOString()).toBe('2026-12-10T10:25:00.000Z');
    expect(t.declaredMajorAt.toISOString()).toBe('2026-12-10T10:40:00.000Z');
    expect(t.rollbackDoneAt.toISOString()).toBe('2026-12-10T11:50:00.000Z');
  });

  it('initial deadline is classification + 4h, about 2h40m after loading', () => {
    const t = demoTimeline(NOW);
    const d = computeDeadlines({ awarenessAt: t.alertAt, classifiedMajorAt: t.declaredMajorAt });
    expect(d.initialBoundBy).toBe('classification+4h');
    expect(d.initialDeadline.toISOString()).toBe('2026-12-10T14:40:00.000Z');
    const left = d.initialDeadline.getTime() - NOW.getTime();
    expect(left).toBeGreaterThan(2 * 3600_000 + 39 * 60_000);
    expect(left).toBeLessThanOrEqual(2 * 3600_000 + 40 * 60_000);
  });

  it('crosses midnight correctly', () => {
    const t = demoTimeline(new Date('2026-12-11T00:30:00Z'));
    expect(t.alertAt.toISOString()).toBe('2026-12-10T22:45:00.000Z');
    expect(hhmmUtc(t.alertAt)).toBe('22:45 UTC');
    // the date is the day before the load
    expect(dateTimeUtc(t.alertAt)).toBe('2026-12-10 22:45 UTC');
  });
});

describe('demoComments', () => {
  it('four comments in time order, each starting with YYYY-MM-DD HH:MM UTC matching the timeline', () => {
    const t = demoTimeline(NOW);
    const c = demoComments(t);
    expect(c).toHaveLength(4);
    expect(c.map((x) => x.slice(0, 20))).toEqual([
      '2026-12-10 10:15 UTC',
      '2026-12-10 10:25 UTC',
      '2026-12-10 10:40 UTC',
      '2026-12-10 11:50 UTC',
    ]);
    expect(c[2]).toMatch(/Major ICT-related incident/);
  });
});

describe('pickIssueType', () => {
  const types = [
    { id: '1', name: 'Sub-task', subtask: true },
    { id: '2', name: 'Service request' },
    { id: '3', name: 'incident' },
    { id: '4', name: 'Task' },
  ];

  it('prefers Incident (case-insensitive) for the main issue', () => {
    expect(pickIssueType(types, MAIN_TYPE_PREFERENCE)?.id).toBe('3');
  });

  it('falls back to the first non-subtask type only when asked to', () => {
    expect(pickIssueType([types[0], types[1]], ['incident'])?.id).toBe('2');
    expect(pickIssueType([types[0], types[1]], ['incident'], false)).toBeNull();
    expect(pickIssueType([types[0]], MAIN_TYPE_PREFERENCE)).toBeNull();
  });

  it('prefers Task for the related issues', () => {
    expect(pickIssueType(types, LINKED_TYPE_PREFERENCE)?.id).toBe('4');
  });
});

describe('payloads', () => {
  it('bulk create: the incident first, then the three related issues, in the project', () => {
    const body = demoIssueUpdates('OPS', '10', '20', demoTimeline(NOW));
    expect(body.issueUpdates).toHaveLength(4);
    expect(body.issueUpdates.map((u) => u.fields.summary)).toEqual([
      'SEPA Instant Payments unavailable – payment-gateway timeouts',
      'Tune payment-gateway DB connection pool for cost optimization',
      'Rollback connection pool config to 200',
      'Add load test gate for DB pool config changes',
    ]);
    expect(body.issueUpdates[0].fields).toMatchObject({ project: { key: 'OPS' }, issuetype: { id: '10' } });
    expect(body.issueUpdates.slice(1).every((u) => u.fields.issuetype.id === '20')).toBe(true);
  });

  it('adfDoc turns "## " paragraphs into headings', () => {
    expect((adfDoc('## Summary\n\nText') as { content: unknown[] }).content).toEqual([
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Summary' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Text' }] },
    ]);
  });

  it('adfDoc splits paragraphs on blank lines', () => {
    expect(adfDoc('a\n\n b \n\n\n')).toEqual({
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
      ],
    });
  });

  it('page titles match the evidence pinning terms', () => {
    expect(demoPages(demoTimeline(NOW)).map((p) => p.title)).toEqual([
      'Runbook: payment-gateway Degradation',
      'Service Overview: SEPA Instant Payments',
      'ICT Incident Classification Policy (DORA)',
    ]);
  });

  it('one demo per project', () => {
    expect(demoKey('OPS')).toBe('demo:OPS');
  });
});

describe('scenario texts use the load time, never the original clock times', () => {
  // 20:03 UTC: none of the generated times (18:15 .. 19:53) can equal an original one.
  const now = new Date('2026-12-10T20:03:00Z');
  const t = demoTimeline(now);
  const ORIGINAL = ['09:12', '09:15', '09:25', '09:40', '11:27'];
  const incident = demoIncident(t);
  const linked = demoLinkedIssues(t);
  const pages = demoPages(t);
  const all = [incident.description, ...demoComments(t), ...linked.map((l) => l.description), ...pages.map((p) => p.storage)];

  it('no hardcoded 09:12 / 09:15 / 09:25 / 09:40 / 11:27', () => {
    for (const text of all) for (const hhmm of ORIGINAL) expect(text).not.toContain(hhmm);
  });

  it('every time in the texts carries its date: no bare "HH:MM UTC"', () => {
    for (const text of all) {
      const times = text.match(/(?:\d{4}-\d{2}-\d{2} )?\d{2}:\d{2} UTC/g) ?? [];
      for (const time of times) expect(time).toMatch(/^2026-12-10 \d{2}:\d{2} UTC$/);
    }
    expect(all.join('\n').match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/g)?.length).toBeGreaterThanOrEqual(12);
  });

  it('placeholders: start, classified and recovered in the incident description', () => {
    expect(incident.description).toContain('SEPA Instant Payments became unavailable from 2026-12-10 18:15 UTC. The incident was classified as a Major ICT-related incident at 2026-12-10 18:43 UTC and the service recovered at 2026-12-10 19:53 UTC.');
    expect(incident.description).toContain('## Start time\n\n2026-12-10 18:15 UTC.');
    expect(incident.description).toContain('merged the previous day');
  });

  it('placeholders in PAY-1, PAY-2 and the policy example', () => {
    expect(linked[0].description).toContain('became unavailable from 2026-12-10 18:15 UTC.');
    expect(linked[1].description).toContain('recovered at 2026-12-10 19:53 UTC.');
    expect(pages[2].storage).toContain('an outage from 2026-12-10 18:15 UTC to 2026-12-10 19:53 UTC affecting');
  });

  it('comment times: alert, pool, classified, recovered', () => {
    expect(demoComments(t).map((c) => c.slice(0, 20))).toEqual([
      '2026-12-10 18:18 UTC',
      '2026-12-10 18:28 UTC',
      '2026-12-10 18:43 UTC',
      '2026-12-10 19:53 UTC',
    ]);
  });

  it('PAY-1 and PAY-2 go to Done, PAY-3 stays', () => {
    expect(linked.map((l) => l.done)).toEqual([true, true, false]);
  });
});

describe('Confluence storage', () => {
  const [runbook, overview, policy] = demoPages(demoTimeline(NOW));

  it('headings are <h2>, Diagnosis and Rollback are ordered lists', () => {
    expect(runbook.storage).toContain('<h2>Diagnosis</h2><ol><li>Check pool metrics');
    expect(runbook.storage).toContain('<h2>Rollback</h2><ol><li>Restore maxPoolSize to 200');
    expect(runbook.storage).toContain('<h2>Symptoms</h2><ul>');
    expect(overview.storage).toContain('<h2>Key configuration</h2><ul><li>config/database.yaml');
  });

  it('the assessment table is a <table>', () => {
    expect(policy.storage).toContain('<table><tbody><tr><th>Criterion</th><th>Assessment</th><th>Indicator</th></tr><tr><td>Clients</td><td>Count</td><td>High</td></tr>');
    expect(policy.storage.match(/<tr>/g)).toHaveLength(7);
    expect(policy.storage).not.toContain('|');
  });
});

describe('bulk results and transitions', () => {
  it('maps created issues to request elements, skipping failures', () => {
    expect(createdElementNumbers(4, [])).toEqual([0, 1, 2, 3]);
    expect(createdElementNumbers(4, [2, undefined])).toEqual([0, 1, 3]);
  });

  it('doneTransition picks an available transition to a done-category status', () => {
    expect(
      doneTransition([
        { id: '11', to: { statusCategory: { key: 'indeterminate' } } },
        { id: '31', isAvailable: false, to: { statusCategory: { key: 'done' } } },
        { id: '41', to: { statusCategory: { key: 'done' } } },
      ]),
    ).toBe('41');
    expect(doneTransition([{ id: '11', to: { statusCategory: { key: 'new' } } }])).toBeNull();
  });
});

describe('priority Highest', () => {
  const t = demoTimeline(NOW);

  it('finds the id of Highest by name, case-insensitive', () => {
    expect(findPriorityId([{ id: '2', name: 'High' }, { id: '1', name: 'highest' }], 'Highest')).toBe('1');
    expect(findPriorityId([{ id: '2', name: 'High' }], 'Highest')).toBeNull();
  });

  it('only the incident carries the priority, and only when the id is known', () => {
    const body = demoIssueUpdates('OPS', '10', '20', t, '1');
    expect(body.issueUpdates[0].fields).toMatchObject({ priority: { id: '1' } });
    expect(body.issueUpdates.slice(1).some((u) => 'priority' in u.fields)).toBe(false);
    expect('priority' in demoIssueUpdates('OPS', '10', '20', t).issueUpdates[0].fields).toBe(false);
    expect('priority' in demoIncidentFields('OPS', '10', t, null)).toBe(false);
  });

  it('recognises an element error about the priority field', () => {
    expect(isPriorityFieldError({ elementErrors: { errors: { priority: "Field 'priority' cannot be set. It is not on the appropriate screen, or unknown." } } })).toBe(true);
    expect(isPriorityFieldError({ elementErrors: { errors: { summary: 'required' } } })).toBe(false);
    expect(isPriorityFieldError({ elementErrors: {} })).toBe(false);
    expect(isPriorityFieldError(undefined)).toBe(false);
  });
});

describe('related issues point at the created incident', () => {
  const linked = demoLinkedIssues(demoTimeline(NOW));
  const text = (adf: unknown) =>
    JSON.stringify(adf);

  it('replaces every NBOPS-1 with the new key', () => {
    for (const issue of linked) {
      expect(issue.description).toContain('NBOPS-1');
      const adf = descriptionWithIncidentKey(issue, 'OPS-42');
      expect(text(adf)).not.toContain('NBOPS-1');
      expect(text(adf)).toContain('OPS-42');
    }
    expect(text(descriptionWithIncidentKey(linked[0], 'OPS-42'))).toContain('See the linked incident OPS-42 for impact and recovery.');
    expect(text(descriptionWithIncidentKey(linked[1], 'OPS-42'))).toContain('during the SEPA Instant Payments incident (OPS-42).');
  });

  it('no update when the key is already NBOPS-1 or the text has no key', () => {
    expect(descriptionWithIncidentKey(linked[0], 'NBOPS-1')).toBeNull();
    expect(descriptionWithIncidentKey({ summary: 's', description: 'no key here' }, 'OPS-42')).toBeNull();
  });
});

describe('issue type in a translated UI (zh-TW site)', () => {
  // Jira returns name in the user's language; untranslatedName stays English.
  const zh = [
    { id: '10001', name: '任務', untranslatedName: 'Task' },
    { id: '10002', name: '事件', untranslatedName: 'Incident' },
    { id: '10003', name: '子任務', untranslatedName: 'Sub-task', subtask: true },
  ];

  it('picks Incident by untranslatedName, not the first type', () => {
    expect(pickIssueType(zh, MAIN_TYPE_PREFERENCE)?.id).toBe('10002');
    expect(pickIssueType(zh, LINKED_TYPE_PREFERENCE)?.id).toBe('10001');
  });

  it('untranslatedName wins over a name that happens to match', () => {
    const types = [
      { id: '1', name: 'Incident', untranslatedName: 'Problem' },
      { id: '2', name: '事件', untranslatedName: 'Incident' },
    ];
    expect(pickIssueType(types, MAIN_TYPE_PREFERENCE)?.id).toBe('2');
  });

  it('falls back to name when untranslatedName is missing', () => {
    expect(pickIssueType([{ id: '1', name: 'Task' }, { id: '2', name: 'Incident' }], MAIN_TYPE_PREFERENCE)?.id).toBe('2');
  });

  it('withUntranslatedNames merges by id from GET /rest/api/3/issuetype', () => {
    const meta = [
      { id: '10001', name: '任務' },
      { id: '10002', name: '事件' },
    ];
    const merged = withUntranslatedNames(meta, [
      { id: '10002', untranslatedName: 'Incident' },
      { id: '10001', untranslatedName: 'Task' },
      { id: '99', untranslatedName: 'Epic' },
    ]);
    expect(merged).toEqual([
      { id: '10001', name: '任務', untranslatedName: 'Task' },
      { id: '10002', name: '事件', untranslatedName: 'Incident' },
    ]);
    expect(pickIssueType(merged, MAIN_TYPE_PREFERENCE)?.id).toBe('10002');
    expect(withUntranslatedNames(meta, [])).toEqual(meta);
  });
});

describe('main incident type on the real site (Jira Service Management, [System] types)', () => {
  // GET createmeta on the acceptance site: name and untranslatedName are both as listed.
  const site = [
    { id: '10002', name: '任務', untranslatedName: 'Task' },
    { id: '10003', name: '子任務', untranslatedName: 'Sub-task', subtask: true },
    { id: '10006', name: '[System] Incident', untranslatedName: '[System] Incident' },
    { id: '10007', name: '[System] Service request', untranslatedName: '[System] Service request' },
    { id: '10008', name: '[System] Service request with approvals', untranslatedName: '[System] Service request with approvals' },
  ];

  it('normalizes "[System] " away, trims and lower-cases', () => {
    expect(normalizeTypeName('[System] Incident')).toBe('incident');
    expect(normalizeTypeName('  [system]   Security Incident ')).toBe('security incident');
    expect(normalizeTypeName('Task')).toBe('task');
    expect(normalizeTypeName(undefined)).toBe('');
  });

  it('picks [System] Incident (10006), not 任務', () => {
    expect(pickMainIssueType(site)?.id).toBe('10006');
  });

  it('related issues still pick Task (10002)', () => {
    expect(pickIssueType(site, LINKED_TYPE_PREFERENCE)?.id).toBe('10002');
  });

  it('Security incident comes second', () => {
    const types = [site[0], { id: '20', name: '[System] Security incident', untranslatedName: '[System] Security incident' }];
    expect(pickMainIssueType(types)?.id).toBe('20');
    expect(pickMainIssueType([...types, site[2]])?.id).toBe('10006');
  });

  it('never picks Post-incident review or a service request; falls back to Task', () => {
    const types = [
      { id: '30', name: '[System] Post-incident review', untranslatedName: '[System] Post-incident review' },
      site[3],
      site[0],
    ];
    expect(pickMainIssueType(types)?.id).toBe('10002');
    expect(pickMainIssueType([types[0], site[3], site[1]])).toBeNull();
  });
});

describe('demo page label and update', () => {
  it('label body and detection', () => {
    expect(demoLabelBody()).toEqual([{ prefix: 'global', name: 'dora-demo' }]);
    expect(hasDemoLabel([{ name: 'runbook' }, { name: 'dora-demo' }])).toBe(true);
    expect(hasDemoLabel([{ name: 'dora-demo-old' }, {}])).toBe(false);
    expect(hasDemoLabel([])).toBe(false);
  });

  it('update body: same title, new storage content, next version number', () => {
    const page = demoPages(demoTimeline(new Date('2026-12-10T20:03:00Z')))[2];
    const body = demoPageUpdateBody('3572024', page, 4);
    expect(body).toMatchObject({
      id: '3572024',
      status: 'current',
      title: 'ICT Incident Classification Policy (DORA)',
      body: { representation: 'storage' },
      version: { number: 5 },
    });
    expect(body.body.value).toContain('an outage from 2026-12-10 18:15 UTC to 2026-12-10 19:53 UTC');
  });
});
