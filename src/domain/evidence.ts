/**
 * Evidence Registry: turns raw Jira/Confluence API responses into an ordered,
 * hashed list of evidence snapshots for one incident.
 *
 * Pure except for SHA-256 (node:crypto), so it runs in the Forge resolver and
 * in unit tests. The resolver only fetches; everything about what counts as
 * evidence, its order, ids, truncation and hashing is decided here.
 *
 * The frontend must only `import type` from this file: node:crypto is not
 * available in the UI Kit bundle.
 */
import { createHash } from 'node:crypto';
import { adfToText } from './adf';
import type { Section } from '../shared/types';

export type EvidenceSource = 'jira-issue' | 'jira-comment' | 'jira-linked-issue' | 'confluence-page';

export interface Evidence {
  /** E1, E2... in collection order. */
  id: string;
  source: EvidenceSource;
  /** Issue key, comment id, or Confluence page id. */
  ref: string;
  url: string;
  title: string;
  /** At most EXCERPT_MAX characters (Unicode code points). */
  excerpt: string;
  /** ISO 8601 UTC. */
  capturedAt: string;
  /** SHA-256 hex of `${title}\n${excerpt}`. */
  contentHash: string;
}

/** A source (or one item of a source) that could not be collected. */
export interface EvidenceWarning {
  source: EvidenceSource;
  /** e.g. linked issue key; absent when the whole source failed. */
  ref?: string;
  message: string;
}

export interface EvidenceRecord {
  /** ISO 8601 UTC. */
  collectedAt: string;
  /** Atlassian accountId from resolver context. */
  collectedBy: string;
  items: Evidence[];
  /** Sources that failed; empty when everything was collected. */
  warnings: EvidenceWarning[];
}

export const EXCERPT_MAX = 500;
/**
 * Worst case at these limits (1 + 50 + 20 + 10 items, every excerpt 500 CJK
 * characters) is ~146 KiB, well under the 240 KiB KVS value limit. At 100
 * comments it was ~236 KiB, too close to the limit.
 */
export const COMMENT_LIMIT = 50;
export const LINKED_ISSUE_LIMIT = 20;
export const CONFLUENCE_PAGE_LIMIT = 10;
/** Forge KVS: 240 KiB per value. Keep headroom for JSON overhead in storage. */
export const KVS_VALUE_LIMIT_BYTES = 240 * 1024;

export function evidenceKey(issueKey: string): string {
  return `evidence:${issueKey}`;
}

/** First `max` Unicode code points; never splits a surrogate pair (CJK, emoji). */
export function truncateChars(s: string, max = EXCERPT_MAX): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join('');
}

export function contentHash(title: string, excerpt: string): string {
  return createHash('sha256').update(`${title}\n${excerpt}`, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// Raw API shapes (only the fields we read)
// ---------------------------------------------------------------------------

export interface JiraIssueResponse {
  id?: string;
  key: string;
  self?: string;
  fields: {
    summary?: string;
    description?: unknown; // ADF
    status?: { name?: string } | null;
    issuelinks?: JiraIssueLink[];
  };
}

export interface JiraLinkedIssueRef {
  key: string;
  self?: string;
  fields?: { summary?: string; status?: { name?: string } | null };
}

export interface JiraIssueLink {
  id?: string;
  type?: { name?: string; inward?: string; outward?: string };
  inwardIssue?: JiraLinkedIssueRef;
  outwardIssue?: JiraLinkedIssueRef;
}

export interface JiraComment {
  id: string;
  self?: string;
  author?: { displayName?: string };
  body?: unknown; // ADF
  created?: string;
}

export interface JiraCommentPage {
  startAt?: number;
  maxResults?: number;
  total?: number;
  comments: JiraComment[];
}

export interface ConfluenceSearchResponse {
  results: Array<{
    title?: string;
    url?: string;
    excerpt?: string;
    content?: { id: string; type?: string; title?: string; _links?: { webui?: string } };
  }>;
  _links?: { base?: string };
}

export interface LinkedIssueFetch {
  /** "relates to", "is blocked by"... as seen from the incident. */
  relation: string;
  key: string;
  detail: Section<JiraIssueResponse>;
}

export interface RawEvidenceSources {
  issue: Section<JiraIssueResponse>;
  comments: Section<JiraCommentPage>;
  linkedIssues: LinkedIssueFetch[];
  /** Set when the issue had more links than were fetched. */
  linkedIssuesTotal?: number;
  confluence: Section<ConfluenceSearchResponse>;
}

// ---------------------------------------------------------------------------
// Helpers used by the resolver to decide what to fetch
// ---------------------------------------------------------------------------

/** Linked issues as seen from the incident, de-duplicated by key, in link order. */
export function linkedIssueTargets(issue: JiraIssueResponse): Array<{ key: string; relation: string }> {
  const seen = new Set<string>();
  const out: Array<{ key: string; relation: string }> = [];
  for (const link of issue.fields.issuelinks ?? []) {
    // outwardIssue: "<this> <type.outward> <other>"; inwardIssue: "<this> <type.inward> <other>".
    const target = link.outwardIssue ?? link.inwardIssue;
    if (!target?.key || seen.has(target.key)) continue;
    seen.add(target.key);
    const relation = (link.outwardIssue ? link.type?.outward : link.type?.inward) ?? link.type?.name ?? 'links to';
    out.push({ key: target.key, relation });
  }
  return out;
}

/** Site origin ("https://x.atlassian.net") from any REST `self` URL. */
export function siteOrigin(...selfUrls: Array<string | undefined>): string {
  for (const u of selfUrls) {
    if (!u) continue;
    try {
      return new URL(u).origin;
    } catch {
      // try the next one
    }
  }
  return '';
}

/**
 * Confluence search excerpts can carry highlight markers and HTML even with
 * the *_unescaped strategies; reduce them to plain text.
 */
export function cleanSearchExcerpt(s: string | undefined): string {
  if (!s) return '';
  return s
    .replace(/@@@(end)?hl@@@/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// The transformation
// ---------------------------------------------------------------------------

type Draft = Omit<Evidence, 'id' | 'capturedAt' | 'contentHash'>;

/**
 * Raw API results -> ordered evidence + warnings.
 * Order: incident, its comments (oldest first), linked issues (link order), Confluence pages.
 * A failed source becomes a warning; it never throws for a failed source.
 */
export function buildEvidence(
  raw: RawEvidenceSources,
  capturedAt: string,
): { items: Evidence[]; warnings: EvidenceWarning[] } {
  const drafts: Draft[] = [];
  const warnings: EvidenceWarning[] = [];

  const origin = siteOrigin(
    raw.issue.ok ? raw.issue.value.self : undefined,
    raw.comments.ok ? raw.comments.value.comments[0]?.self : undefined,
  );
  const browse = (key: string) => (origin ? `${origin}/browse/${key}` : `/browse/${key}`);

  // 1. The incident itself
  let incidentKey: string | undefined;
  if (raw.issue.ok) {
    const issue = raw.issue.value;
    incidentKey = issue.key;
    drafts.push({
      source: 'jira-issue',
      ref: issue.key,
      url: browse(issue.key),
      title: issue.fields.summary ?? issue.key,
      excerpt: truncateChars(adfToText(issue.fields.description)),
    });
  } else {
    warnings.push({ source: 'jira-issue', message: raw.issue.error });
  }

  // 2. Comments, oldest first, one evidence item each
  if (raw.comments.ok) {
    const page = raw.comments.value;
    const comments = [...page.comments].sort((a, b) => (a.created ?? '').localeCompare(b.created ?? ''));
    for (const c of comments) {
      const who = c.author?.displayName ?? 'unknown';
      const key = incidentKey ?? '';
      drafts.push({
        source: 'jira-comment',
        ref: c.id,
        url: key ? `${browse(key)}?focusedCommentId=${encodeURIComponent(c.id)}` : '',
        title: `Comment by ${who}${c.created ? ` at ${c.created}` : ''}`,
        excerpt: truncateChars(adfToText(c.body)),
      });
    }
    if (typeof page.total === 'number' && page.total > page.comments.length) {
      warnings.push({
        source: 'jira-comment',
        message: `Only ${page.comments.length} of ${page.total} comments were collected`,
      });
    }
  } else {
    warnings.push({ source: 'jira-comment', message: raw.comments.error });
  }

  // 3. Linked issues, one evidence item each
  for (const link of raw.linkedIssues) {
    if (!link.detail.ok) {
      warnings.push({ source: 'jira-linked-issue', ref: link.key, message: link.detail.error });
      continue;
    }
    const li = link.detail.value;
    const status = li.fields.status?.name ?? 'unknown status';
    drafts.push({
      source: 'jira-linked-issue',
      ref: li.key,
      url: browse(li.key),
      title: `${link.relation} ${li.key}: ${li.fields.summary ?? ''} [${status}]`.trim(),
      excerpt: truncateChars(adfToText(li.fields.description)),
    });
  }
  if (raw.linkedIssuesTotal !== undefined && raw.linkedIssuesTotal > raw.linkedIssues.length) {
    warnings.push({
      source: 'jira-linked-issue',
      message: `Only ${raw.linkedIssues.length} of ${raw.linkedIssuesTotal} linked issues were collected`,
    });
  }

  // 4. Confluence pages
  if (raw.confluence.ok) {
    const base = raw.confluence.value._links?.base ?? '';
    for (const r of raw.confluence.value.results) {
      if (!r.content?.id) continue;
      drafts.push({
        source: 'confluence-page',
        ref: r.content.id,
        url: base + (r.content._links?.webui ?? r.url ?? ''),
        title: r.content.title ?? r.title ?? r.content.id,
        excerpt: truncateChars(cleanSearchExcerpt(r.excerpt)),
      });
    }
  } else {
    warnings.push({ source: 'confluence-page', message: raw.confluence.error });
  }

  const items = drafts.map((d, i) => ({
    id: `E${i + 1}`,
    ...d,
    capturedAt,
    contentHash: contentHash(d.title, d.excerpt),
  }));
  return { items, warnings };
}

/** UTF-8 size of the record as JSON, to check against the KVS value limit before writing. */
export function recordSizeBytes(record: EvidenceRecord): number {
  return Buffer.byteLength(JSON.stringify(record), 'utf8');
}

export function isEvidenceRecord(v: unknown): v is EvidenceRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<EvidenceRecord>;
  return (
    typeof r.collectedAt === 'string' &&
    typeof r.collectedBy === 'string' &&
    Array.isArray(r.items) &&
    (r.warnings === undefined || Array.isArray(r.warnings))
  );
}
