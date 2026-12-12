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
import { isAuditComment } from './auditComments';
import { parseJiraDateTime } from './jiraDate';
import { DEFAULT_TIME_ZONE, formatDualTime } from './time';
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
  /** SHA-256 hex of `${title}\n${excerpt}` only (status and statusCategory are not part of it). */
  contentHash: string;
  /** Workflow status name in the site's language, for the incident and linked issues. Not part of the hash. */
  status?: string;
  /**
   * Jira status category of `status` (language-independent; the panel shows To Do / In Progress /
   * Done). Not part of the hash. Absent on items captured before it was read.
   */
  statusCategory?: { key: StatusCategoryKey };
}

/** Jira status category keys (GET /rest/api/3/statuscategory); "undefined" (no category) is not stored. */
export const STATUS_CATEGORY_KEYS = ['new', 'indeterminate', 'done'] as const;
export type StatusCategoryKey = (typeof STATUS_CATEGORY_KEYS)[number];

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

export const EXCERPT_MAX = 1500;
/**
 * Fetch limits. With 1500-character excerpts the worst case (86 items, every
 * excerpt 1500 CJK characters, ~4.6 KB each) would be ~390 KiB, over the
 * 240 KiB KVS value limit, so buildEvidence also enforces ITEMS_BUDGET_BYTES
 * (see fitToBudget) instead of cutting these counts for every incident.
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
/** Budget for the items array; the rest of the 240 KiB covers metadata and warnings. */
export const ITEMS_BUDGET_BYTES = 200 * 1024;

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
    status?: JiraStatus | null;
    issuelinks?: JiraIssueLink[];
  };
}

export interface JiraLinkedIssueRef {
  key: string;
  self?: string;
  fields?: { summary?: string; status?: JiraStatus | null };
}

/** fields.status of a Jira issue: the name is in the site's language, statusCategory.key is not. */
export interface JiraStatus {
  name?: string;
  statusCategory?: { key?: string } | null;
}

const isStatusCategoryKey = (k: unknown): k is StatusCategoryKey =>
  typeof k === 'string' && (STATUS_CATEGORY_KEYS as ReadonlyArray<string>).includes(k);

/** The status name and category of an issue, each only when present. */
function statusOf(status: JiraStatus | null | undefined): Pick<Evidence, 'status' | 'statusCategory'> {
  const key = status?.statusCategory?.key;
  return {
    ...(status?.name ? { status: status.name } : {}),
    ...(isStatusCategoryKey(key) ? { statusCategory: { key } } : {}),
  };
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

/** v2 GET /wiki/api/v2/pages/{id}?body-format=atlas_doc_format (fields we read). */
export interface ConfluencePageResponse {
  id: string;
  title?: string;
  body?: { atlas_doc_format?: { value?: string; representation?: string } };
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
  /** Page bodies for the selected pages, by page id. Missing or failed: the search excerpt is used. */
  pageBodies?: Record<string, Section<ConfluencePageResponse>>;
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

/** Plain text of a v2 page body in atlas_doc_format (its value is an ADF JSON string). */
export function pageBodyText(page: ConfluencePageResponse): string | null {
  const value = page.body?.atlas_doc_format?.value;
  if (typeof value !== 'string') return null;
  try {
    return adfToText(JSON.parse(value));
  } catch {
    return null;
  }
}

/** "2026-12-10 07:28 UTC (08:28 CET)" from a Jira datetime; the raw string if it cannot be parsed. */
export function commentTime(jiraDateTime: string | undefined, timeZone: string = DEFAULT_TIME_ZONE): string {
  const d = parseJiraDateTime(jiraDateTime);
  return d ? formatDualTime(d, timeZone) : (jiraDateTime ?? '');
}

/**
 * "Comment by {author} · posted {2026-12-10 07:28 UTC (08:28 CET)}". The
 * posting time is labelled so it is not read as the time of an event the
 * comment text describes; the text itself is in the excerpt.
 */
export function commentTitle(author: string, created: string | undefined, timeZone: string = DEFAULT_TIME_ZONE): string {
  return `Comment by ${author} · posted ${commentTime(created, timeZone)}`;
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
  /** Entity time zone for comment titles (ENTITY_TIMEZONE). */
  timeZone: string = DEFAULT_TIME_ZONE,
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
      ...statusOf(issue.fields.status),
    });
  } else {
    warnings.push({ source: 'jira-issue', message: raw.issue.error });
  }

  // 2. Comments, oldest first, one evidence item each (not the app's audit comments)
  if (raw.comments.ok) {
    const page = raw.comments.value;
    const comments = [...page.comments].sort((a, b) => (a.created ?? '').localeCompare(b.created ?? ''));
    for (const c of comments) {
      const text = adfToText(c.body);
      // The app's own approval / submission records are not incident evidence.
      if (isAuditComment(text)) continue;
      drafts.push({
        source: 'jira-comment',
        ref: c.id,
        url: commentPath(incidentKey, c.id),
        title: commentTitle(c.author?.displayName ?? 'Unknown', c.created, timeZone),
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
      ...statusOf(li.fields.status),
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
      const id = r.content!.id;
      // Page body (up to EXCERPT_MAX); the short search excerpt only as a fallback.
      const body = raw.pageBodies?.[id];
      let text = body?.ok ? pageBodyText(body.value) : null;
      if (text === null) {
        if (body && !body.ok) {
          warnings.push({ source: 'confluence-page', ref: id, message: `Page body unavailable, search excerpt used: ${body.error}` });
        } else if (body?.ok) {
          warnings.push({ source: 'confluence-page', ref: id, message: 'Page body could not be read, search excerpt used' });
        }
        text = cleanSearchExcerpt(r.excerpt);
      }
      drafts.push({
        source: 'confluence-page',
        ref: id,
        url: confluencePath(r.content!._links?.webui ?? r.url ?? ''),
        title: r.content!.title ?? r.title ?? id,
        excerpt: truncateChars(text),
      });
    }
  } else {
    warnings.push({ source: 'confluence-page', message: raw.confluence.error });
  }

  const fitted = fitToBudget(drafts);
  warnings.push(...fitted.warnings);

  const items = fitted.drafts.map((d, i) => ({
    id: `E${i + 1}`,
    ...d,
    capturedAt,
    contentHash: contentHash(d.title, d.excerpt),
  }));
  return { items, warnings };
}

/** Serialized size of an item once id, capturedAt and contentHash are added. */
function draftBytes(d: Draft): number {
  // id (~6) + capturedAt (24) + contentHash (64) + their keys and quotes ≈ 140 bytes.
  return Buffer.byteLength(JSON.stringify(d), 'utf8') + 140;
}

/**
 * Keeps the items within ITEMS_BUDGET_BYTES so the record always fits one KVS
 * value. Drops, until it fits: the least relevant Confluence pages (last
 * first), then the newest comments, then the last linked issues. The incident
 * itself is never dropped. One warning per source that lost items.
 */
export function fitToBudget(
  drafts: Draft[],
  budget = ITEMS_BUDGET_BYTES,
): { drafts: Draft[]; warnings: EvidenceWarning[] } {
  const kept = [...drafts];
  let total = kept.reduce((n, d) => n + draftBytes(d), 0);
  const dropped: Partial<Record<EvidenceSource, number>> = {};
  const order: EvidenceSource[] = ['confluence-page', 'jira-comment', 'jira-linked-issue'];
  for (const source of order) {
    while (total > budget) {
      // Comments are oldest-first and pages most-relevant-first, so the last one is the one to drop.
      let idx = -1;
      for (let i = kept.length - 1; i >= 0; i--) {
        if (kept[i].source === source) {
          idx = i;
          break;
        }
      }
      if (idx === -1) break;
      total -= draftBytes(kept[idx]);
      kept.splice(idx, 1);
      dropped[source] = (dropped[source] ?? 0) + 1;
    }
  }
  const label: Record<EvidenceSource, string> = {
    'confluence-page': 'least relevant Confluence pages',
    'jira-comment': 'newest comments',
    'jira-linked-issue': 'linked issues',
    'jira-issue': 'incident',
  };
  const warnings = order
    .filter((s) => dropped[s])
    .map((s) => ({
      source: s,
      message: `${dropped[s]} ${label[s]} omitted to stay within the ${Math.round(KVS_VALUE_LIMIT_BYTES / 1024)} KiB storage limit`,
    }));
  return { drafts: kept, warnings };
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
    // statusCategory is optional: snapshots from before it was read have none.
    r.items.every((e: Partial<Evidence> | null) => e?.statusCategory === undefined || isStatusCategoryKey(e.statusCategory?.key)) &&
    (r.warnings === undefined || Array.isArray(r.warnings))
  );
}
