import { describe, expect, it } from 'vitest';
import { computeDeadlines } from './deadlines';
import {
  adfDoc,
  DEMO_LINKED_ISSUES,
  DEMO_PAGES,
  demoComments,
  demoIssueUpdates,
  demoKey,
  demoTimeline,
  hhmmUtc,
  LINKED_TYPE_PREFERENCE,
  MAIN_TYPE_PREFERENCE,
  pickIssueType,
} from './demoScenario';

const NOW = new Date('2026-12-10T12:00:37.500Z');

describe('demoTimeline', () => {
  it('places the events 105 / 95 / 80 / 10 minutes before now, on whole minutes', () => {
    const t = demoTimeline(NOW);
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
  });
});

describe('demoComments', () => {
  it('four comments in time order, each starting with HH:MM UTC matching the timeline', () => {
    const t = demoTimeline(NOW);
    const c = demoComments(t);
    expect(c).toHaveLength(4);
    expect(c.map((x) => x.slice(0, 9))).toEqual(['10:15 UTC', '10:25 UTC', '10:40 UTC', '11:50 UTC']);
    expect(c[2]).toMatch(/major ICT-related incident/);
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

  it('falls back to the first non-subtask type', () => {
    expect(pickIssueType([types[0], types[1], types[3]], MAIN_TYPE_PREFERENCE)?.id).toBe('2');
    expect(pickIssueType([types[0]], MAIN_TYPE_PREFERENCE)).toBeNull();
  });

  it('prefers Task for the related issues', () => {
    expect(pickIssueType(types, LINKED_TYPE_PREFERENCE)?.id).toBe('4');
  });
});

describe('payloads', () => {
  it('bulk create: the incident first, then the three related issues, in the project', () => {
    const body = demoIssueUpdates('OPS', '10', '20');
    expect(body.issueUpdates).toHaveLength(1 + DEMO_LINKED_ISSUES.length);
    expect(body.issueUpdates[0].fields).toMatchObject({ project: { key: 'OPS' }, issuetype: { id: '10' } });
    expect(body.issueUpdates.slice(1).every((u) => u.fields.issuetype.id === '20')).toBe(true);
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
    expect(DEMO_PAGES.map((p) => p.title)).toEqual([
      'Payment Gateway Runbook',
      'Payment Gateway Service Overview',
      'ICT Incident Classification Policy',
    ]);
  });

  it('one demo per project', () => {
    expect(demoKey('OPS')).toBe('demo:OPS');
  });
});
