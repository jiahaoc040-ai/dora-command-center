import { describe, expect, it } from 'vitest';
import {
  caseKey,
  classifyAsMajor,
  isRegulatoryCase,
  openCase,
  panelState,
  parseAwarenessAt,
  validateCriteria,
  type RegulatoryCase,
} from './regulatoryCase';

const entity = { name: 'NovaBank', lei: '', type: 'credit-institution', memberState: 'DE' };
const now = new Date('2026-12-10T09:40:00Z');

function opened(): RegulatoryCase {
  return openCase({
    issueKey: 'NBOPS-1',
    awarenessAt: '2026-12-10T09:12:00Z',
    entity,
    entityIncidentCode: 'NB-NBOPS-1',
    now,
  });
}

describe('panel state machine', () => {
  it('no case -> open -> classified', () => {
    expect(panelState(null)).toBe('no-case');
    expect(panelState(undefined)).toBe('no-case');

    const open = opened();
    expect(panelState(open)).toBe('open');
    expect(open.classifiedMajorAt).toBeUndefined();
    expect(open.classification).toBeUndefined();

    const classified = classifyAsMajor(open, {
      criteria: ['critical-services', 'clients-transactions'],
      rationale: 'SEPA Instant Payments unavailable across five member states.',
      decidedBy: 'account-123',
      now,
    });
    expect(panelState(classified)).toBe('classified');
    expect(classified.classifiedMajorAt).toBe('2026-12-10T09:40:00.000Z');
    expect(classified.classification).toEqual({
      // Stored in definition order, not click order.
      criteria: ['clients-transactions', 'critical-services'],
      decidedBy: 'account-123',
      decidedAt: '2026-12-10T09:40:00.000Z',
      rationale: 'SEPA Instant Payments unavailable across five member states.',
    });
    // Opening fields survive classification untouched.
    expect(classified.awarenessAt).toBe(open.awarenessAt);
    expect(classified.entity).toEqual(entity);
    expect(classified.entityIncidentCode).toBe('NB-NBOPS-1');
  });

  it('cannot classify before opening a case', () => {
    expect(() =>
      classifyAsMajor(null, { criteria: ['data-losses'], rationale: 'x', decidedBy: 'a', now }),
    ).toThrow(/No regulatory case/);
  });

  it('cannot classify twice', () => {
    const classified = classifyAsMajor(opened(), {
      criteria: ['data-losses'],
      rationale: 'x',
      decidedBy: 'a',
      now,
    });
    expect(() =>
      classifyAsMajor(classified, { criteria: ['data-losses'], rationale: 'y', decidedBy: 'b', now }),
    ).toThrow(/already been classified/);
  });

  it('does not mutate the open case when classifying', () => {
    const open = opened();
    classifyAsMajor(open, { criteria: ['data-losses'], rationale: 'x', decidedBy: 'a', now });
    expect(open.classification).toBeUndefined();
    expect(open.classifiedMajorAt).toBeUndefined();
  });
});

describe('openCase validation', () => {
  it('normalizes awarenessAt to ISO UTC, including Jira offset format', () => {
    expect(parseAwarenessAt('2026-12-10T10:12:00.000+0100')).toBe('2026-12-10T09:12:00.000Z');
    expect(parseAwarenessAt('2026-12-10T09:12:00Z')).toBe('2026-12-10T09:12:00.000Z');
  });

  it('rejects missing, zone-less, and garbage awarenessAt', () => {
    for (const bad of [undefined, null, '', '  ', '2026-12-10T09:12:00', 'tomorrow', 42]) {
      expect(() => parseAwarenessAt(bad)).toThrow(RangeError);
    }
  });

  it('rejects awareness in the future', () => {
    expect(() =>
      openCase({
        issueKey: 'NBOPS-1',
        awarenessAt: '2026-12-10T10:40:00Z',
        entity,
        entityIncidentCode: 'NB-NBOPS-1',
        now,
      }),
    ).toThrow(/future/);
  });
});

describe('classifyAsMajor validation', () => {
  it('requires at least one known criterion and dedupes', () => {
    expect(() => validateCriteria([])).toThrow(/at least one/);
    expect(() => validateCriteria(undefined)).toThrow(/at least one/);
    expect(() => validateCriteria(['reputational-impact'])).toThrow(/Unknown/);
    expect(validateCriteria(['data-losses', 'data-losses'])).toEqual(['data-losses']);
  });

  it('requires a rationale and a decidedBy', () => {
    expect(() =>
      classifyAsMajor(opened(), { criteria: ['data-losses'], rationale: '  ', decidedBy: 'a', now }),
    ).toThrow(/rationale/);
    expect(() =>
      classifyAsMajor(opened(), { criteria: ['data-losses'], rationale: 'x', decidedBy: '', now }),
    ).toThrow(/decidedBy/);
  });

  it('rejects classification before awareness', () => {
    expect(() =>
      classifyAsMajor(opened(), {
        criteria: ['data-losses'],
        rationale: 'x',
        decidedBy: 'a',
        now: new Date('2026-12-10T09:00:00Z'),
      }),
    ).toThrow(/precede awarenessAt/);
  });
});

describe('storage shape', () => {
  it('keys cases by issue', () => {
    expect(caseKey('NBOPS-1')).toBe('case:NBOPS-1');
  });

  it('recognizes stored cases and rejects other shapes', () => {
    expect(isRegulatoryCase(opened())).toBe(true);
    expect(isRegulatoryCase(null)).toBe(false);
    expect(isRegulatoryCase({ issueKey: 'NBOPS-1' })).toBe(false);
    expect(isRegulatoryCase('case:NBOPS-1')).toBe(false);
  });
});
