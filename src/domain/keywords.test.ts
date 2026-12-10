import { describe, expect, it } from 'vitest';
import {
  buildRelevantPagesCql,
  cqlTerm,
  extractKeywords,
  isPinnedTitle,
  isTemplateTitle,
} from './keywords';

describe('extractKeywords', () => {
  it('keeps technical terms and drops stopwords and incident noise', () => {
    expect(
      extractKeywords([
        'Payment-gateway 5xx errors after SEPA DB connection pool exhaustion',
      ]),
    ).toEqual(['connection pool', 'Payment-gateway', 'SEPA', 'DB', '5xx']);
  });

  it('combines the incident with linked issue summaries and ranks shared words higher', () => {
    const kws = extractKeywords([
      'Card payments failing in DE',
      'Auth gateway latency spike',
      'Gateway timeouts on settlement',
    ]);
    expect(kws[0]).toBe('card payments');
    expect(kws).toContain('DE');
    // "gateway" appears in two summaries, so it outranks single-mention words.
    expect(kws.indexOf('gateway')).toBeLessThan(kws.indexOf('latency'));
    expect(kws).not.toContain('failing');
  });

  it('returns at most 5 keywords', () => {
    expect(extractKeywords(['alpha bravo charlie delta echo foxtrot golf hotel'])).toHaveLength(5);
    expect(extractKeywords(['alpha bravo charlie'], 2)).toEqual(['alpha', 'bravo']);
  });

  it('de-duplicates case-insensitively, keeping the first form', () => {
    expect(extractKeywords(['SEPA outage', 'sepa batch delayed'])).toEqual(['SEPA', 'batch', 'delayed']);
  });

  it('keeps CJK terms', () => {
    expect(extractKeywords(['支付閘道 timeout'])).toEqual(['支付閘道', 'timeout']);
  });

  it('drops bare numbers and one/two-letter lowercase words', () => {
    expect(extractKeywords(['v2 db 42 3.1 is up'])).toEqual([]);
  });

  it('handles empty input', () => {
    expect(extractKeywords([])).toEqual([]);
    expect(extractKeywords([null, undefined, ''])).toEqual([]);
    expect(extractKeywords(['Incident: outage, failing, degraded'])).toEqual([]);
  });
});

describe('buildRelevantPagesCql', () => {
  it('ORs keyword text matches with the pinned titles', () => {
    expect(buildRelevantPagesCql('PAYENG', ['SEPA', 'connection pool'])).toBe(
      'space = "PAYENG" AND type = page AND (text ~ "SEPA" OR text ~ "\\"connection pool\\"" OR ' +
        'title ~ "Runbook" OR title ~ "Policy" OR title ~ "\\"Service Overview\\"")',
    );
  });

  it('still finds pinned pages when there are no keywords', () => {
    expect(buildRelevantPagesCql('OPS', [])).toBe(
      'space = "OPS" AND type = page AND (title ~ "Runbook" OR title ~ "Policy" OR title ~ "\\"Service Overview\\"")',
    );
  });

  it('cannot be broken out of with quotes or backslashes', () => {
    expect(cqlTerm('a" OR space = "X')).toBe('"\\"a OR space = X\\""');
    expect(cqlTerm('x\\')).toBe('"x"');
  });
});

describe('title rules', () => {
  it('pinned titles', () => {
    expect(isPinnedTitle('Card outage Runbook')).toBe(true);
    expect(isPinnedTitle('ICT Risk Policy')).toBe(true);
    expect(isPinnedTitle('Payments Service  Overview')).toBe(true);
    expect(isPinnedTitle('Escalation matrix')).toBe(false);
  });

  it('template titles', () => {
    expect(isTemplateTitle('範本 - 會議記錄')).toBe(true);
    expect(isTemplateTitle('Template: Decision log')).toBe(true);
    expect(isTemplateTitle('template - project plan')).toBe(true);
    expect(isTemplateTitle('Runbook template usage')).toBe(false);
  });
});
