/**
 * Evidence Registry: turns raw Jira/Confluence API responses into an ordered,
 * hashed list of evidence snapshots for one incident.
 *
 * Pure except for SHA-256 (node:crypto), so it runs in the Forge resolver and
 * in unit tests. The resolver only fetches; everything about what counts as
 * evidence, its order, ids, titles, URLs, truncation and hashing is decided here.
 *
 * The frontend must only `import type` from this file: node:crypto is not
 * available in the UI Kit bundle.
 */
import { createHash } from 'node:crypto';
import { adfToText } from './adf';
import { parseJiraDateTime } from './jiraDate';
import { isPinnedTitle, isTemplateTitle } from './keywords';
import type { Section } from '../shared/types';

export type EvidenceSource = 'jira-issue' | 'jira-comment' | 'jira-linked-issue' | 'confluence-page';

export interface Evidence {
  /** E1, E2... in collection order. */
  id: string;
  source: EvidenceSource;
  /** Issue key, comment id, or Confluence page id. */
  ref: string;
  /**
   * Site-relative URL (/browse/KEY, /wiki/spaces/...). UI Kit Link resolves
   * relative paths against the site; REST `self` URLs from asUser() calls point
   * at api.atlassian.com, so they are never used to build links.
   */
  url: string;
  title: string;
  /** At most EXCERPT_MAX characters (Unicode code points). */
  excerpt: string;
  /** ISO 8601 UTC. */
  capturedAt: string;
  /** SHA-256 hex of `${title}\n${excerpt}`. */
  contentHash: string;
  /** Workflow status, for linked issues. Not part of the hash. */
  status?: string;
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
export const COMMENT_TITLE_CHARS = 60;
/**
 * Worst case at these limits (1 + 50 + 20 + 10 + 5 items, every excerpt 500
 * CJK characters) is ~155 KiB, under the 240 KiB KVS value limit with room
 * to spare. At 100 comments it was ~236 KiB, too close to the limit.
 */
export const COMMENT_LIMIT = 50;
export const LINKED_ISSUE_LIMIT = 20;
/** Keyword-relevant pages kept, by relevance. */
export const CONFLUENCE_PAGE_LIMIT = 10;
/** Runbook / Policy / Service Overview pages kept in addition, by relevance. */
export const PINNED_PAGE_LIMIT = 5;
/** Results requested from search, before templates and the homepage are dropped. */
export const CONFLUENCE_SEARCH_LIMIT = 30;
/** Forge KVS: 240 KiB per value. */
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
// Site-relative URLs
// ---------------------------------------------------------------------------

export const issuePath = (key: string) => `/browse/${encodeURIComponent(key)}`;
export const commentPath = (key: string, commentId: string) =>
  `${issuePath(key)}?focusedCommentId=${encodeURIComponent(commentId)}`;
/** Search `_links.webui` is relative to /wiki ("/spaces/KEY/pages/123/Title"). */
export const confluencePath = (webui: string) => (webui.startsWith('/wiki/') ? webui : `/wiki${webui}`);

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

export interface ConfluenceSearchResult {
  title?: string;
  url?: string;
  excerpt?: string;
  score?: number;
  content?: { id: string; type?: string; title?: string; _links?: { webui?: string } };
}

export interface ConfluenceSearchResponse {
  results: ConfluenceSearchResult[];
  _links?: { base?: string };
}

export interface LinkedIssueFetch {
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
  /** Homepage id of RUNBOOK_SPACE_KEY (v2 GET /spaces), excluded from evidence. Omitted = not looked up. */
  spaceHomepageId?: Section<string | null>;
}

// ---------------------------------------------------------------------------
// Helpers used by the resolver to decide what to fetch
// ---------------------------------------------------------------------------

/** Linked issues of the incident, de-duplicated by key, in link order, with their embedded summary. */
export function linkedIssueTargets(issue: JiraIssueResponse): Array<{ key: string; summary: string }> {
  const seen = new Set<string>();
  const out: Array<{ key: string; summary: string }> = [];
  for (const link of issue.fields.issuelinks ?? []) {
    const target = link.outwardIssue ?? link.inwardIssue;
    if (!target?.key || seen.has(target.key)) continue;
    seen.add(target.key);
    out.push({ key: target.key, summary: target.fields?.summary ?? '' });
  }
  return out;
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

/** "MM/DD HH:mm UTC" from a Jira datetime; the raw string if it cannot be parsed. */
export function shortUtc(jiraDateTime: string | undefined): string {
  const d = parseJiraDateTime(jiraDateTime);
  if (!d) return jiraDateTime ?? '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

/** `{author} · {MM/DD HH:mm UTC} — "{first 60 chars}…"` */
export function commentTitle(author: string, created: string | undefined, text: string): string {
  const head = `${author} · ${shortUtc(created)}`;
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return head;
  const chars = Array.from(flat);
  const quote = chars.length > COMMENT_TITLE_CHARS ? `${chars.slice(0, COMMENT_TITLE_CHARS).join('')}…` : flat;
  return `${head} — "${quote}"`;
}

/**
 * Search results -> the pages kept as evidence:
 *  - drop the space homepage and titles starting with 範本 / Template
 *  - keep the top CONFLUENCE_PAGE_LIMIT keyword matches and, in addition, the
 *    top PINNED_PAGE_LIMIT Runbook / Policy / Service Overview pages
 *  - order by relevance score (API order when there is no score)
 */
export function selectRelevantPages(
  results: ConfluenceSearchResult[],
  homepageId: string | null | undefined,
): ConfluenceSearchResult[] {
  const ranked = results
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.content?.id && (!r.content.type || r.content.type === 'page'))
    .filter(({ r }) => r.content!.id !== homepageId)
    .filter(({ r }) => !isTemplateTitle(r.content!.title ?? r.title ?? ''))
    .sort((a, b) => (b.r.score ?? 0) - (a.r.score ?? 0) || a.i - b.i);

  const seen = new Set<string>();
  const unique = ranked.filter(({ r }) => !seen.has(r.content!.id) && seen.add(r.content!.id));
  const pinned = unique.filter(({ r }) => isPinnedTitle(r.content!.title ?? r.title ?? '')).slice(0, PINNED_PAGE_LIMIT);
  const others = unique.filter(({ r }) => !isPinnedTitle(r.content!.title ?? r.title ?? '')).slice(0, CONFLUENCE_PAGE_LIMIT);
  return [...pinned, ...others].sort((a, b) => (b.r.score ?? 0) - (a.r.score ?? 0) || a.i - b.i).map(({ r }) => r);
}

// ---------------------------------------------------------------------------
// The transformation
// ---------------------------------------------------------------------------

type Draft = Omit<Evidence, 'id' | 'capturedAt' | 'contentHash'>;

/**
 * Raw API results -> ordered evidence + warnings.
 * Order: incident, its comments (oldest first), linked issues (link order), Confluence pages (relevance).
 * A failed source becomes a warning; it never throws for a failed source.
 */
export function buildEvidence(
  raw: RawEvidenceSources,
  capturedAt: string,
  incidentKey: string,
): { items: Evidence[]; warnings: EvidenceWarning[] } {
  const drafts: Draft[] = [];
  const warnings: EvidenceWarning[] = [];

  // 1. The incident itself
  if (raw.issue.ok) {
    const issue = raw.issue.value;
    drafts.push({
      source: 'jira-issue',
      ref: issue.key,
      url: issuePath(issue.key),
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
      const text = adfToText(c.body);
      drafts.push({
        source: 'jira-comment',
        ref: c.id,
        url: commentPath(incidentKey, c.id),
        title: commentTitle(c.author?.displayName ?? 'Unknown', c.created, text),
        excerpt: truncateChars(text),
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
    drafts.push({
      source: 'jira-linked-issue',
      ref: li.key,
      url: issuePath(li.key),
      title: `${li.key}: ${li.fields.summary ?? ''}`.trim(),
      excerpt: truncateChars(adfToText(li.fields.description)),
      ...(li.fields.status?.name ? { status: li.fields.status.name } : {}),
    });
  }
  if (raw.linkedIssuesTotal !== undefined && raw.linkedIssuesTotal > raw.linkedIssues.length) {
    warnings.push({
      source: 'jira-linked-issue',
      message: `Only ${raw.linkedIssues.length} of ${raw.linkedIssuesTotal} linked issues were collected`,
    });
  }

  // 4. Confluence pages relevant to the incident
  let homepageId: string | null = null;
  if (raw.spaceHomepageId && !raw.spaceHomepageId.ok) {
    warnings.push({
      source: 'confluence-page',
      message: `Could not look up the space homepage, so it is not excluded: ${raw.spaceHomepageId.error}`,
    });
  } else if (raw.spaceHomepageId?.ok) {
    homepageId = raw.spaceHomepageId.value;
  }
  if (raw.confluence.ok) {
    for (const r of selectRelevantPages(raw.confluence.value.results, homepageId)) {
      drafts.push({
        source: 'confluence-page',
        ref: r.content!.id,
        url: confluencePath(r.content!._links?.webui ?? r.url ?? ''),
        title: r.content!.title ?? r.title ?? r.content!.id,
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

// ---------------------------------------------------------------------------
// Stored records
// ---------------------------------------------------------------------------

/**
 * Repairs links in records stored before site-relative URLs (Day 3), which
 * pointed at https://api.atlassian.com/... and 404ed. Applied when reading;
 * the stored record is not rewritten. Only `url` changes: titles, excerpts
 * and contentHash stay exactly as captured, so the evidence is unchanged.
 */
export function repairStoredUrls(record: EvidenceRecord, incidentKey: string): EvidenceRecord {
  const fix = (e: Evidence): string => {
    if (e.url.startsWith('/')) return e.url;
    switch (e.source) {
      case 'jira-issue':
      case 'jira-linked-issue':
        return issuePath(e.ref);
      case 'jira-comment':
        return commentPath(incidentKey, e.ref);
      case 'confluence-page': {
        const i = e.url.indexOf('/wiki/');
        return i >= 0 ? e.url.slice(i) : e.url;
      }
    }
  };
  return { ...record, warnings: record.warnings ?? [], items: record.items.map((e) => ({ ...e, url: fix(e) })) };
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
