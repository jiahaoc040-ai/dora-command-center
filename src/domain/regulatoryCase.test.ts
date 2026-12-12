import { describe, expect, it } from 'vitest';
import {
  caseKey,
  classifyAsMajor,
  isRegulatoryCase,
  openCase,
  panelState,
  parseAwarenessAt,
  validateClassifiedMajorAt,
  validateCriteria,
  ART_8_1_ERROR,
  ART_9_5_B_LABEL,
  MAJOR_CRITERIA,
  meetsArt81,
  type MajorCriterionId,
  type RegulatoryCase,
} from './regulatoryCase';
import { DEMO_CLASSIFICATION } from './demoScenario';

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

/** Meets Delegated Regulation (EU) 2024/1772 Art. 8(1): critical services plus two other criteria. */
const MAJOR: MajorCriterionId[] = ['clients-transactions', 'geographical-spread', 'critical-services'];

describe('panel state machine', () => {
  it('no case -> open -> classified', () => {
    expect(panelState(null)).toBe('no-case');
    expect(panelState(undefined)).toBe('no-case');

    const open = opened();
    expect(panelState(open)).toBe('open');
    expect(open.classifiedMajorAt).toBeUndefined();
    expect(open.classification).toBeUndefined();

    const classified = classifyAsMajor(open, {
      criteria: ['critical-services', 'geographical-spread', 'clients-transactions'],
      rationale: 'SEPA Instant Payments unavailable across five member states.',
      decidedBy: 'account-123',
      now,
    });
    expect(panelState(classified)).toBe('classified');
    expect(classified.classifiedMajorAt).toBe('2026-12-10T09:40:00.000Z');
    expect(classified.classification).toEqual({
      // Stored in definition order, not click order.
      criteria: ['clients-transactions', 'geographical-spread', 'critical-services'],
      dataLossesArt95b: false,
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
      classifyAsMajor(null, { criteria: MAJOR, rationale: 'x', decidedBy: 'a', now }),
    ).toThrow(/No regulatory case/);
  });

  it('cannot classify twice', () => {
    const classified = classifyAsMajor(opened(), {
      criteria: MAJOR,
      rationale: 'x',
      decidedBy: 'a',
      now,
    });
    expect(() =>
      classifyAsMajor(classified, { criteria: MAJOR, rationale: 'y', decidedBy: 'b', now }),
    ).toThrow(/already been classified/);
  });

  it('does not mutate the open case when classifying', () => {
    const open = opened();
    classifyAsMajor(open, { criteria: MAJOR, rationale: 'x', decidedBy: 'a', now });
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

describe('classification criteria follow Annex II field 2.5 of ITS 2025/302', () => {
  /** docs/its-2025-302.pdf, Annex II, 2.5 "Choice (multiple)", copied verbatim and in order. */
  const OFFICIAL_2_5 = [
    'clients, financial counterparts and transactions affected',
    'reputational impact',
    'duration and service downtime',
    'geographical spread',
    'data losses',
    'critical services affected',
    'economic impact',
  ];

  it('the seven labels are the official names, in the official order (only the first letter capitalised)', () => {
    expect(MAJOR_CRITERIA.map((c) => c.label.charAt(0).toLowerCase() + c.label.slice(1))).toEqual(OFFICIAL_2_5);
    expect(MAJOR_CRITERIA.every((c) => c.label.charAt(0) === c.label.charAt(0).toUpperCase())).toBe(true);
  });

  it('the ids of stored cases are unchanged; reputational-impact is added', () => {
    expect(MAJOR_CRITERIA.map((c) => c.id)).toEqual([
      'clients-transactions',
      'reputational-impact',
      'duration-downtime',
      'geographical-spread',
      'data-losses',
      'critical-services',
      'economic-impact',
    ]);
  });

  it('a case can be classified on Reputational impact; criteria are kept in the official order', () => {
    expect(validateCriteria(['reputational-impact'])).toEqual(['reputational-impact']);
    expect(validateCriteria(['economic-impact', 'reputational-impact', 'clients-transactions'])).toEqual([
      'clients-transactions',
      'reputational-impact',
      'economic-impact',
    ]);
  });
});

describe('classifyAsMajor validation', () => {
  it('requires at least one known criterion and dedupes', () => {
    expect(() => validateCriteria([])).toThrow(/at least one/);
    expect(() => validateCriteria(undefined)).toThrow(/at least one/);
    expect(() => validateCriteria(['reputation'])).toThrow(/Unknown/);
    expect(validateCriteria(['data-losses', 'data-losses'])).toEqual(['data-losses']);
  });

  it('requires a rationale and a decidedBy', () => {
    expect(() =>
      classifyAsMajor(opened(), { criteria: MAJOR, rationale: '  ', decidedBy: 'a', now }),
    ).toThrow(/rationale/);
    expect(() =>
      classifyAsMajor(opened(), { criteria: MAJOR, rationale: 'x', decidedBy: '', now }),
    ).toThrow(/decidedBy/);
  });

  it('rejects classification before awareness', () => {
    expect(() =>
      classifyAsMajor(opened(), {
        criteria: MAJOR,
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

describe('classifiedMajorAt input', () => {
  const entity2 = { name: 'NovaBank', lei: '', type: 'credit-institution', memberState: 'DE' };
  const now2 = new Date('2026-12-10T10:00:00Z');
  const openCase2 = () =>
    openCase({ issueKey: 'NBOPS-1', awarenessAt: '2026-12-10T09:12:00Z', entity: entity2, entityIncidentCode: 'NB-NBOPS-1', now: now2 });
  const classify = (classifiedMajorAt: unknown, now = now2) =>
    classifyAsMajor(openCase2(), { criteria: MAJOR, rationale: 'r', decidedBy: 'acc', classifiedMajorAt, now });

  it('stores the entered time; decidedAt is when it was recorded', () => {
    const c = classify('2026-12-10T09:40:00.000Z');
    expect(c.classifiedMajorAt).toBe('2026-12-10T09:40:00.000Z');
    expect(c.classification?.decidedAt).toBe('2026-12-10T10:00:00.000Z');
  });

  it('defaults to now when omitted', () => {
    expect(classify(undefined).classifiedMajorAt).toBe('2026-12-10T10:00:00.000Z');
  });

  it('cannot be before awareness', () => {
    expect(() => classify('2026-12-10T09:11:59Z')).toThrow(/before the awareness time/);
    expect(classify('2026-12-10T09:12:00Z').classifiedMajorAt).toBe('2026-12-10T09:12:00.000Z');
  });

  it('cannot be in the future (beyond clock skew)', () => {
    expect(() => classify('2026-12-10T10:06:00Z')).toThrow(/in the future/);
    expect(classify('2026-12-10T10:04:00Z').classifiedMajorAt).toBe('2026-12-10T10:04:00.000Z');
  });

  it('needs a time zone', () => {
    expect(() => classify('2026-12-10T09:40')).toThrow(/time zone/);
    expect(() => classify(42)).toThrow(/required/);
  });

  it('validateClassifiedMajorAt normalises offsets to UTC', () => {
    expect(validateClassifiedMajorAt('2026-12-10T10:40:00+01:00', '2026-12-10T09:12:00.000Z', now2)).toBe(
      '2026-12-10T09:40:00.000Z',
    );
  });
});

describe('major incident under Delegated Regulation (EU) 2024/1772 Art. 8(1)', () => {
  const classify = (criteria: MajorCriterionId[], dataLossesArt95b?: unknown) =>
    classifyAsMajor(opened(), { criteria, dataLossesArt95b, rationale: 'r', decidedBy: 'acc', now });
  const others = MAJOR_CRITERIA.map((c) => c.id).filter((id) => id !== 'critical-services');

  it('the error text', () => {
    expect(ART_8_1_ERROR).toBe(
      'Not a major incident under Art. 8(1) of Delegated Regulation (EU) 2024/1772: critical services must be affected, plus either the Art. 9(5)(b) data-loss threshold or at least two other criteria.',
    );
    expect(ART_9_5_B_LABEL).toMatch(/Art\. 9\(5\)\(b\)/);
  });

  it('only Economic impact: rejected', () => {
    expect(() => classify(['economic-impact'])).toThrow(ART_8_1_ERROR);
  });

  it('Critical services + one other criterion: rejected', () => {
    expect(() => classify(['critical-services', 'economic-impact'])).toThrow(ART_8_1_ERROR);
    // Data losses without Art. 9(5)(b) counts as one other threshold (9(5)(a))
    expect(() => classify(['critical-services', 'data-losses'], false)).toThrow(ART_8_1_ERROR);
  });

  it('Critical services + two other criteria: accepted', () => {
    const c = classify(['critical-services', 'economic-impact', 'reputational-impact']);
    expect(c.classification!.criteria).toEqual(['reputational-impact', 'critical-services', 'economic-impact']);
    expect(c.classification!.dataLossesArt95b).toBe(false);
  });

  it('Critical services + Data losses with Art. 9(5)(b): accepted and stored', () => {
    const c = classify(['critical-services', 'data-losses'], true);
    expect(c.classification).toMatchObject({ criteria: ['data-losses', 'critical-services'], dataLossesArt95b: true });
  });

  it('every criterion except Critical services: rejected', () => {
    expect(() => classify(others, true)).toThrow(ART_8_1_ERROR);
  });

  it('Art. 9(5)(b) needs Data losses, and must be a boolean', () => {
    expect(() => classify(['critical-services', 'economic-impact'], true)).toThrow(/only be selected with Data losses/);
    expect(() => classify(['critical-services', 'data-losses'], 'yes')).toThrow(/true or false/);
  });

  it('the demo scenario passes', () => {
    expect(meetsArt81(DEMO_CLASSIFICATION.criteria, false)).toBe(true);
    expect(classify(DEMO_CLASSIFICATION.criteria).classification!.criteria).toEqual(DEMO_CLASSIFICATION.criteria);
  });

  it('a stored case classified before this check (no dataLossesArt95b, one criterion) is still read', () => {
    const stored = { ...opened(), classifiedMajorAt: now.toISOString(), classification: { criteria: ['economic-impact'], decidedBy: 'a', decidedAt: now.toISOString(), rationale: 'r' } };
    expect(isRegulatoryCase(stored)).toBe(true);
    expect(panelState(stored as RegulatoryCase)).toBe('classified');
  });
});
