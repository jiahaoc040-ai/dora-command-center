/**
 * Keyword extraction and CQL building for finding Confluence pages relevant
 * to an incident. Pure, no dependencies.
 *
 * Input: the incident summary and the summaries of its linked issues.
 * Output: up to 5 search terms, most specific first:
 *   1. known multi-word technical terms   ("connection pool", "load balancer")
 *   2. compound tokens                     ("payment-gateway", "tls1.2", "k8s/api")
 *   3. acronyms and CJK terms              ("SEPA", "DB", "支付")
 *   4. other non-stopwords, by how many summaries mention them, then first appearance
 */

export const MAX_KEYWORDS = 5;

/** Titles that are always included, whether or not they match a keyword. */
export const PINNED_TITLE_TERMS = ['Runbook', 'Policy', 'Service Overview'] as const;

/**
 * Multi-word terms kept together. Matched case-insensitively on word
 * boundaries before tokenising; extend as the incident vocabulary grows.
 */
export const KNOWN_PHRASES = [
  'connection pool',
  'load balancer',
  'rate limit',
  'rate limiting',
  'message queue',
  'card payments',
  'card payment',
  'core banking',
  'api gateway',
  'payment gateway',
  'disk space',
  'memory leak',
  'certificate expiry',
  'dns resolution',
  'data centre',
  'data center',
  'batch job',
  'thread pool',
  'circuit breaker',
  'instant payments',
] as const;

/** English function words plus words that appear in almost every incident title. */
const STOPWORDS = new Set(
  `a an the and or but nor of in on at to for from with without by via into onto over under
  is are was were be been being am do does did has have had not no yes
  this that these those it its as all any some each per than then there here
  after before during due since until while when where which who what why how
  can could should would will may might must shall up out off about again
  very more most less least new old high low many much few
  incident incidents issue issues problem problems ticket error errors
  fail fails failed failing failure failures down outage outages degraded degradation
  intermittent intermittently partial partially unavailable impact impacted impacting
  affecting affected investigate investigating investigation check checking
  update updated users user customer customers service services some multiple
  slow slowness not working broken unable cannot can't won't isn't`
    .split(/\s+/)
    .filter(Boolean),
);

const CJK_RUN = /[\u3400-\u9fff\uf900-\ufaff]{2,}/g;
const TOKEN = /[A-Za-z0-9](?:[A-Za-z0-9._\-/]*[A-Za-z0-9])?/g;

interface Candidate {
  term: string;
  weight: number;
  docs: Set<number>;
  firstSeen: number;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractKeywords(texts: Array<string | null | undefined>, max = MAX_KEYWORDS): string[] {
  const candidates = new Map<string, Candidate>();
  let order = 0;

  const add = (term: string, weight: number, doc: number) => {
    const key = term.toLowerCase();
    const existing = candidates.get(key);
    if (existing) {
      existing.docs.add(doc);
      existing.weight = Math.max(existing.weight, weight);
    } else {
      candidates.set(key, { term, weight, docs: new Set([doc]), firstSeen: order++ });
    }
  };

  texts.forEach((raw, doc) => {
    if (!raw) return;
    let text = raw;

    for (const phrase of KNOWN_PHRASES) {
      const re = new RegExp(`\\b${escapeRegExp(phrase)}\\b`, 'gi');
      if (re.test(text)) {
        add(phrase, 4, doc);
        text = text.replace(re, ' ');
      }
    }

    for (const m of text.match(CJK_RUN) ?? []) add(m, 2, doc);

    for (const token of text.match(TOKEN) ?? []) {
      const lower = token.toLowerCase();
      if (STOPWORDS.has(lower)) continue;
      if (/^[0-9.]+$/.test(token)) continue; // bare numbers and versions
      if (/[._\-/]/.test(token)) {
        add(token, 3, doc); // payment-gateway, tls1.2
      } else if (/^[A-Z][A-Z0-9]{1,7}$/.test(token)) {
        add(token, 2, doc); // SEPA, DB, S3
      } else if (token.length >= 3) {
        add(lower, 1, doc);
      }
    }
  });

  return [...candidates.values()]
    .sort((a, b) => b.weight - a.weight || b.docs.size - a.docs.size || a.firstSeen - b.firstSeen)
    .slice(0, max)
    .map((c) => c.term);
}

/** A CQL string literal; multi-word terms become an exact phrase (`"\"connection pool\""`). */
export function cqlTerm(term: string): string {
  const safe = term.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return safe.includes(' ') ? `"\\"${safe}\\""` : `"${safe}"`;
}

/**
 * space = KEY AND type = page AND (text ~ kw1 OR ... OR title ~ "Runbook" OR ...)
 * No ORDER BY: results come back ranked by relevance and carry a score.
 */
export function buildRelevantPagesCql(spaceKey: string, keywords: string[]): string {
  const clauses = [
    ...keywords.map((k) => `text ~ ${cqlTerm(k)}`),
    ...PINNED_TITLE_TERMS.map((t) => `title ~ ${cqlTerm(t)}`),
  ];
  return `space = "${spaceKey}" AND type = page AND (${clauses.join(' OR ')})`;
}

const PINNED_TITLE = new RegExp(PINNED_TITLE_TERMS.map(escapeRegExp).join('|').replace(/ /g, '\\s+'), 'i');

export function isPinnedTitle(title: string): boolean {
  return PINNED_TITLE.test(title);
}

/** "範本 - 會議記錄", "Template: Decision log" and similar. */
export function isTemplateTitle(title: string): boolean {
  return /^\s*(範本|template)/i.test(title);
}
