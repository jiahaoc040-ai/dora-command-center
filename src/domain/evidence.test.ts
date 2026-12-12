import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adfToText } from './adf';
import { approvalCommentText, isAuditComment, submissionCommentText } from './auditComments';
import { demoComments, demoTimeline } from './demoScenario';
import {
  buildEvidence,
  cleanSearchExcerpt,
  COMMENT_LIMIT,
  commentTitle,
  CONFLUENCE_PAGE_LIMIT,
  contentHash,
  evidenceKey,
  EXCERPT_MAX,
  KVS_VALUE_LIMIT_BYTES,
  LINKED_ISSUE_LIMIT,
  linkedIssueTargets,
  PINNED_PAGE_LIMIT,
  recordSizeBytes,
  repairStoredUrls,
  selectRelevantPages,
  commentTime,
  truncateChars,
  fitToBudget,
  isEvidenceRecord,
  pageBodyText,
  type ConfluencePageResponse,
  type ConfluenceSearchResponse,
  type ConfluenceSearchResult,
  type EvidenceRecord,
  type JiraCommentPage,
  type JiraIssueResponse,
  type RawEvidenceSources,
} from './evidence';

const AT = '2026-12-12T09:00:00.000Z';
// asUser() REST responses carry api.atlassian.com self links: these must never become evidence URLs.
const API = 'https://api.atlassian.com/ex/jira/0000-cloud-id';

const adf = (...paragraphs: string[]) => ({
  type: 'doc',
  version: 1,
  content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});

const incident: JiraIssueResponse = {
  id: '10001',
  key: 'NBOPS-1',
  self: `${API}/rest/api/3/issue/10001`,
  fields: {
    summary: 'Card payments failing in DE',
    description: adf('SEPA card authorisations time out.', 'Started 08:12 UTC.'),
    issuelinks: [
      {
        id: '1',
        type: { name: 'Relates', inward: 'relates to', outward: 'relates to' },
        outwardIssue: { key: 'PAY-1', fields: { summary: 'Auth gateway', status: { name: 'Open' } } },
      },
      {
        id: '2',
        type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        inwardIssue: { key: 'PAY-2', fields: { summary: 'DB failover', status: { name: 'Done' } } },
      },
      // Same issue linked twice: collected once.
      {
        id: '3',
        type: { name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
        outwardIssue: { key: 'PAY-1' },
      },
    ],
  },
};

const LONG_COMMENT =
  'Failover to the secondary DB completed at 08:39; card authorisations are recovering but latency is still elevated.';

const comments: JiraCommentPage = {
  startAt: 0,
  maxResults: 50,
  total: 2,
  comments: [
    // Deliberately out of order: evidence is ordered oldest first.
    {
      id: '20002',
      self: `${API}/rest/api/3/issue/10001/comment/20002`,
      author: { displayName: 'Lena Vogel' },
      body: adf(LONG_COMMENT),
      created: '2026-12-12T09:40:00.000+0100',
    },
    {
      id: '20001',
      self: `${API}/rest/api/3/issue/10001/comment/20001`,
      author: { displayName: 'Jonas Weber' },
      body: adf('Paging the payments on-call.'),
      created: '2026-12-12T08:15:00.000+0000',
    },
  ],
};

const linkedDetail = (key: string, summary: string, status: string, text: string): JiraIssueResponse => ({
  key,
  self: `${API}/rest/api/3/issue/${key}`,
  fields: { summary, status: { name: status }, description: adf(text) },
});

const page = (id: string, title: string, score: number, excerpt = ''): ConfluenceSearchResult => ({
  title,
  excerpt,
  score,
  content: { id, type: 'page', title, _links: { webui: `/spaces/PAYENG/pages/${id}` } },
});

const confluence: ConfluenceSearchResponse = {
  _links: { base: 'https://api.atlassian.com/ex/confluence/0000-cloud-id/wiki' },
  results: [
    page('98001', 'Card outage Runbook', 9, 'Step 1: check the @@@hl@@@gateway@@@endhl@@@ &amp; failover'),
    page('98002', 'SEPA gateway architecture', 7, 'Components'),
  ],
};

const allOk = (): RawEvidenceSources => ({
  issue: { ok: true, value: incident },
  comments: { ok: true, value: comments },
  linkedIssues: [
    { key: 'PAY-1', detail: { ok: true, value: linkedDetail('PAY-1', 'Auth gateway', 'Open', 'Gateway latency spike') } },
    { key: 'PAY-2', detail: { ok: true, value: linkedDetail('PAY-2', 'DB failover', 'Done', 'Primary DB failover') } },
  ],
  confluence: { ok: true, value: confluence },
  spaceHomepageId: { ok: true, value: '90000' },
});

const build = (raw: RawEvidenceSources) => buildEvidence(raw, AT, 'NBOPS-1');

describe('buildEvidence: transformation', () => {
  it('produces items in order incident, comments (oldest first), linked issues, Confluence, with sequential ids', () => {
    const { items, warnings } = build(allOk());
    expect(warnings).toEqual([]);
    expect(items.map((e) => [e.id, e.source, e.ref])).toEqual([
      ['E1', 'jira-issue', 'NBOPS-1'],
      ['E2', 'jira-comment', '20001'],
      ['E3', 'jira-comment', '20002'],
      ['E4', 'jira-linked-issue', 'PAY-1'],
      ['E5', 'jira-linked-issue', 'PAY-2'],
      ['E6', 'confluence-page', '98001'],
      ['E7', 'confluence-page', '98002'],
    ]);
    expect(items.every((e) => e.capturedAt === AT)).toBe(true);
  });

  it('never uses api.atlassian.com: every URL is site-relative', () => {
    const { items } = build(allOk());
    expect(items.map((e) => e.url)).toEqual([
      '/browse/NBOPS-1',
      '/browse/NBOPS-1?focusedCommentId=20001',
      '/browse/NBOPS-1?focusedCommentId=20002',
      '/browse/PAY-1',
      '/browse/PAY-2',
      '/wiki/spaces/PAYENG/pages/98001',
      '/wiki/spaces/PAYENG/pages/98002',
    ]);
    expect(items.some((e) => e.url.includes('api.atlassian.com'))).toBe(false);
  });

  it('maps the incident: summary as title, description as plain text', () => {
    const [e1] = build(allOk()).items;
    expect(e1.title).toBe('Card payments failing in DE');
    expect(e1.excerpt).toBe('SEPA card authorisations time out.\nStarted 08:12 UTC.');
  });

  it('comment title: "Comment by {author} · posted {time}", the text stays in the excerpt', () => {
    const { items } = build(allOk());
    expect(items[1].title).toBe('Comment by Jonas Weber · posted 2026-12-12 08:15 UTC (09:15 CET)');
    // +0100 is converted to UTC.
    expect(items[2].title).toBe('Comment by Lena Vogel · posted 2026-12-12 08:40 UTC (09:40 CET)');
    expect(items[2].excerpt).toBe(LONG_COMMENT);
  });

  it('linked issue title is "KEY: summary"; status is a separate field', () => {
    const e4 = build(allOk()).items[3];
    expect(e4.title).toBe('PAY-1: Auth gateway');
    expect(e4.status).toBe('Open');
    expect(e4.excerpt).toBe('Gateway latency spike');
  });

  it('maps Confluence results with a cleaned excerpt', () => {
    const e6 = build(allOk()).items[5];
    expect(e6.title).toBe('Card outage Runbook');
    expect(e6.excerpt).toBe('Step 1: check the gateway & failover');
  });

  it('caps every excerpt at 1500 characters, counting CJK and emoji as one each', () => {
    expect(EXCERPT_MAX).toBe(1500);
    const long = '事故'.repeat(1000) + '🔥'.repeat(10); // 2010 code points
    const raw = allOk();
    raw.issue = { ok: true, value: { ...incident, fields: { ...incident.fields, description: long } } };
    const [e1] = build(raw).items;
    expect(Array.from(e1.excerpt)).toHaveLength(EXCERPT_MAX);
    expect(e1.excerpt).toBe('事故'.repeat(750));
  });

  it('handles an issue with no description, links or comments', () => {
    const raw: RawEvidenceSources = {
      issue: { ok: true, value: { key: 'NBOPS-9', fields: { summary: 'Quiet one' } } },
      comments: { ok: true, value: { total: 0, comments: [] } },
      linkedIssues: [],
      confluence: { ok: true, value: { results: [] } },
    };
    const { items, warnings } = buildEvidence(raw, AT, 'NBOPS-9');
    expect(items).toHaveLength(1);
    expect(items[0].excerpt).toBe('');
    expect(warnings).toEqual([]);
  });
});

describe('comment titles', () => {
  it('commentTime uses the full UTC (local) format and passes unparseable values through', () => {
    expect(commentTime('2026-01-05T23:30:00.000-0200')).toBe('2026-01-06 01:30 UTC (02:30 CET)');
    expect(commentTime('2026-12-10T07:28:00.000+0000', 'Europe/Berlin')).toBe('2026-12-10 07:28 UTC (08:28 CET)');
    expect(commentTime('yesterday')).toBe('yesterday');
  });

  it('labels the posting time, so an event time in the text is not read as a contradiction', () => {
    expect(commentTitle('A', '2026-12-10T07:29:00Z')).toBe('Comment by A · posted 2026-12-10 07:29 UTC (08:29 CET)');
    expect(commentTitle('A', '2026-12-10T07:29:00Z', 'UTC')).toBe('Comment by A · posted 2026-12-10 07:29 UTC');
  });
});

describe('Confluence page bodies', () => {
  const body = (id: string, ...paragraphs: string[]): ConfluencePageResponse => ({
    id,
    body: { atlas_doc_format: { representation: 'atlas_doc_format', value: JSON.stringify(adf(...paragraphs)) } },
  });

  it('uses the page body (ADF -> text) instead of the short search excerpt', () => {
    const raw = allOk();
    raw.pageBodies = { '98001': { ok: true, value: body('98001', 'Step 1: fail over the gateway.', 'Step 2: notify the regulator.') } };
    const e6 = build(raw).items[5];
    expect(e6.excerpt).toBe('Step 1: fail over the gateway.\nStep 2: notify the regulator.');
  });

  it('falls back to the search excerpt with a warning when the body cannot be read', () => {
    const raw = allOk();
    raw.pageBodies = {
      '98001': { ok: false, error: 'HTTP 403' },
      '98002': { ok: true, value: { id: '98002', body: { atlas_doc_format: { value: '{not json' } } } },
    };
    const { items, warnings } = build(raw);
    expect(items[5].excerpt).toBe('Step 1: check the gateway & failover');
    expect(items[6].excerpt).toBe('Components');
    expect(warnings).toEqual([
      { source: 'confluence-page', ref: '98001', message: 'Page body unavailable, search excerpt used: HTTP 403' },
      { source: 'confluence-page', ref: '98002', message: 'Page body could not be read, search excerpt used' },
    ]);
  });

  it('pageBodyText returns null without an atlas_doc_format body', () => {
    expect(pageBodyText({ id: '1' })).toBeNull();
    expect(pageBodyText(body('1', 'a'))).toBe('a');
  });
});

describe('selectRelevantPages', () => {
  const templates = [
    page('1', '範本 - 會議記錄', 50),
    page('2', '範本 - 決策說明文件', 49),
    page('3', 'Template: Project plan', 48),
  ];

  it('drops the homepage and template pages', () => {
    const results = [...templates, page('90000', 'Payments Engineering', 40), page('5', 'SEPA gateway', 10)];
    expect(selectRelevantPages(results, '90000').map((r) => r.content!.id)).toEqual(['5']);
  });

  it('keeps 10 keyword pages plus up to 5 pinned pages, ordered by relevance', () => {
    const keywordPages = Array.from({ length: 14 }, (_, i) => page(`k${i}`, `Gateway note ${i}`, 30 - i));
    const pinnedPages = Array.from({ length: 7 }, (_, i) => page(`p${i}`, `Runbook ${i}`, 5 - i * 0.1));
    const out = selectRelevantPages([...pinnedPages, ...keywordPages], null);
    expect(out).toHaveLength(CONFLUENCE_PAGE_LIMIT + PINNED_PAGE_LIMIT);
    expect(out.filter((r) => r.content!.id.startsWith('k'))).toHaveLength(10);
    expect(out.filter((r) => r.content!.id.startsWith('p')).map((r) => r.content!.id)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
    const scores = out.map((r) => r.score!);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it('pinned pages are kept even when they rank below 10 keyword pages', () => {
    const keywordPages = Array.from({ length: 12 }, (_, i) => page(`k${i}`, `Gateway note ${i}`, 50 - i));
    const out = selectRelevantPages([...keywordPages, page('pol', 'ICT Risk Policy', 0.1)], null);
    expect(out.map((r) => r.content!.id)).toContain('pol');
  });

  it('keeps API order when results carry no score, and de-duplicates', () => {
    const a = { ...page('a', 'A', 0), score: undefined };
    const b = { ...page('b', 'B', 0), score: undefined };
    expect(selectRelevantPages([a, b, a], null).map((r) => r.content!.id)).toEqual(['a', 'b']);
  });
});

describe('contentHash', () => {
  it('is SHA-256 hex of title + "\\n" + excerpt', () => {
    const expected = createHash('sha256').update('T\nX').digest('hex');
    expect(contentHash('T', 'X')).toBe(expected);
    expect(contentHash('T', 'X')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('same content gives the same hash across runs and capture times', () => {
    const a = build(allOk()).items;
    const b = buildEvidence(allOk(), '2027-01-01T00:00:00.000Z', 'NBOPS-1').items;
    expect(a.map((e) => e.contentHash)).toEqual(b.map((e) => e.contentHash));
  });

  it('status and URL are not part of the hash', () => {
    const raw = allOk();
    raw.linkedIssues[0] = {
      key: 'PAY-1',
      detail: { ok: true, value: linkedDetail('PAY-1', 'Auth gateway', 'Closed', 'Gateway latency spike') },
    };
    expect(build(raw).items[3].contentHash).toBe(build(allOk()).items[3].contentHash);
  });

  it('any change to title or excerpt changes the hash; the separator matters', () => {
    expect(contentHash('a', 'b')).not.toBe(contentHash('a', 'c'));
    expect(contentHash('a', 'b')).not.toBe(contentHash('b', 'b'));
    expect(contentHash('ab', '')).not.toBe(contentHash('a', 'b'));
  });

  it('hashes UTF-8 consistently for non-ASCII text', () => {
    expect(contentHash('事故', '說明')).toBe(createHash('sha256').update('事故\n說明', 'utf8').digest('hex'));
  });
});

describe('buildEvidence: partial failures', () => {
  it('Confluence without permission becomes a warning; Jira evidence is still collected', () => {
    const raw = allOk();
    raw.confluence = { ok: false, error: 'Confluence search: HTTP 403 {"message":"Forbidden"}' };
    const { items, warnings } = build(raw);
    expect(items.map((e) => e.source)).not.toContain('confluence-page');
    expect(items).toHaveLength(5);
    expect(warnings).toEqual([{ source: 'confluence-page', message: 'Confluence search: HTTP 403 {"message":"Forbidden"}' }]);
  });

  it('homepage lookup failing is a warning; pages are still collected', () => {
    const raw = allOk();
    raw.spaceHomepageId = { ok: false, error: 'HTTP 401 scope does not match' };
    const { items, warnings } = build(raw);
    expect(items.filter((e) => e.source === 'confluence-page')).toHaveLength(2);
    expect(warnings).toEqual([
      { source: 'confluence-page', message: 'Could not look up the space homepage, so it is not excluded: HTTP 401 scope does not match' },
    ]);
  });

  it('one inaccessible linked issue is skipped with a warning naming it; ids stay contiguous', () => {
    const raw = allOk();
    raw.linkedIssues[0] = { key: 'PAY-1', detail: { ok: false, error: 'HTTP 404' } };
    const { items, warnings } = build(raw);
    expect(items.map((e) => e.id)).toEqual(['E1', 'E2', 'E3', 'E4', 'E5', 'E6']);
    expect(items.find((e) => e.ref === 'PAY-1')).toBeUndefined();
    expect(warnings).toEqual([{ source: 'jira-linked-issue', ref: 'PAY-1', message: 'HTTP 404' }]);
  });

  it('comments failing still yields issue, links and pages', () => {
    const raw = allOk();
    raw.comments = { ok: false, error: 'Jira GET comments: HTTP 500' };
    const { items, warnings } = build(raw);
    expect(items.map((e) => e.source)).toEqual([
      'jira-issue',
      'jira-linked-issue',
      'jira-linked-issue',
      'confluence-page',
      'confluence-page',
    ]);
    expect(warnings).toHaveLength(1);
  });

  it('issue failing: comment links still use the incident key from context', () => {
    const raw = allOk();
    raw.issue = { ok: false, error: 'HTTP 403' };
    const { items, warnings } = build(raw);
    expect(items[0].source).toBe('jira-comment');
    expect(items[0].url).toBe('/browse/NBOPS-1?focusedCommentId=20001');
    expect(warnings[0]).toEqual({ source: 'jira-issue', message: 'HTTP 403' });
  });

  it('everything failing returns no items and one warning per source, without throwing', () => {
    const fail = { ok: false as const, error: 'down' };
    const { items, warnings } = build({ issue: fail, comments: fail, linkedIssues: [], confluence: fail });
    expect(items).toEqual([]);
    expect(warnings.map((w) => w.source)).toEqual(['jira-issue', 'jira-comment', 'confluence-page']);
  });

  it('warns when comments or links were truncated by the fetch limits', () => {
    const raw = allOk();
    raw.comments = { ok: true, value: { ...comments, total: 250 } };
    raw.linkedIssuesTotal = 30;
    const { warnings } = build(raw);
    expect(warnings).toEqual([
      { source: 'jira-comment', message: 'Only 2 of 250 comments were collected' },
      { source: 'jira-linked-issue', message: 'Only 2 of 30 linked issues were collected' },
    ]);
  });
});

describe('repairStoredUrls (records stored before relative URLs)', () => {
  const old: EvidenceRecord = {
    collectedAt: AT,
    collectedBy: 'acc-1',
    warnings: [],
    items: [
      { id: 'E1', source: 'jira-issue', ref: 'NBOPS-1', url: 'https://api.atlassian.com/browse/NBOPS-1', title: 't', excerpt: 'x', capturedAt: AT, contentHash: 'h1' },
      { id: 'E2', source: 'jira-comment', ref: '20001', url: 'https://api.atlassian.com/browse/NBOPS-1?focusedCommentId=20001', title: 't', excerpt: 'x', capturedAt: AT, contentHash: 'h2' },
      { id: 'E3', source: 'jira-linked-issue', ref: 'PAY-1', url: 'https://api.atlassian.com/browse/PAY-1', title: 't', excerpt: 'x', capturedAt: AT, contentHash: 'h3' },
      { id: 'E4', source: 'confluence-page', ref: '98001', url: 'https://api.atlassian.com/ex/confluence/abc/wiki/spaces/PAYENG/pages/98001', title: 't', excerpt: 'x', capturedAt: AT, contentHash: 'h4' },
    ],
  };

  it('rewrites only the URLs to site-relative paths; hashes and titles untouched', () => {
    const fixed = repairStoredUrls(old, 'NBOPS-1');
    expect(fixed.items.map((e) => e.url)).toEqual([
      '/browse/NBOPS-1',
      '/browse/NBOPS-1?focusedCommentId=20001',
      '/browse/PAY-1',
      '/wiki/spaces/PAYENG/pages/98001',
    ]);
    expect(fixed.items.map((e) => e.contentHash)).toEqual(['h1', 'h2', 'h3', 'h4']);
    expect(old.items[0].url).toBe('https://api.atlassian.com/browse/NBOPS-1'); // input not mutated
  });

  it('leaves already-relative records unchanged', () => {
    const current = build(allOk());
    const rec: EvidenceRecord = { collectedAt: AT, collectedBy: 'a', ...current };
    expect(repairStoredUrls(rec, 'NBOPS-1')).toEqual(rec);
  });
});

describe('helpers', () => {
  it('linkedIssueTargets: de-duplicated keys with embedded summaries (used for keywords)', () => {
    expect(linkedIssueTargets(incident)).toEqual([
      { key: 'PAY-1', summary: 'Auth gateway' },
      { key: 'PAY-2', summary: 'DB failover' },
    ]);
  });

  it('cleanSearchExcerpt strips markers, tags and entities', () => {
    expect(cleanSearchExcerpt('<b>Run</b>book @@@hl@@@x@@@endhl@@@ &lt;ok&gt;&nbsp;now')).toBe('Runbook x <ok> now');
    expect(cleanSearchExcerpt(undefined)).toBe('');
  });

  it('truncateChars leaves short strings alone', () => {
    expect(truncateChars('abc', 5)).toBe('abc');
  });

  it('evidenceKey and record size', () => {
    expect(evidenceKey('NBOPS-1')).toBe('evidence:NBOPS-1');
    const { items, warnings } = build(allOk());
    const size = recordSizeBytes({ collectedAt: AT, collectedBy: 'acc-1', items, warnings });
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThan(240 * 1024);
  });

  it('worst case at the fetch limits is trimmed to fit one KVS value', () => {
    // Every source at its fetch limit, every excerpt 1500 CJK characters (~4.6 KB per item).
    const cjk = (n: number) => '事'.repeat(n);
    const raw: RawEvidenceSources = {
      issue: { ok: true, value: { ...incident, fields: { ...incident.fields, description: cjk(2000) } } },
      comments: {
        ok: true,
        value: {
          total: COMMENT_LIMIT,
          comments: Array.from({ length: COMMENT_LIMIT }, (_, i) => ({
            id: String(30000 + i),
            author: { displayName: 'Someone With A Long Name' },
            body: cjk(2000),
            created: `2026-12-12T${String(8 + Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00.000+0000`,
          })),
        },
      },
      linkedIssues: Array.from({ length: LINKED_ISSUE_LIMIT }, (_, i) => ({
        key: `PAY-${i}`,
        detail: { ok: true as const, value: linkedDetail(`PAY-${i}`, cjk(80), 'Waiting for support', cjk(2000)) },
      })),
      confluence: {
        ok: true,
        value: {
          results: Array.from({ length: CONFLUENCE_PAGE_LIMIT + PINNED_PAGE_LIMIT }, (_, i) =>
            page(`p${i}`, i < PINNED_PAGE_LIMIT ? `Runbook ${i}` : `Note ${i}`, 100 - i, cjk(2000)),
          ),
        },
      },
    };
    const { items, warnings } = build(raw);
    const size = recordSizeBytes({ collectedAt: AT, collectedBy: 'acc-1', items, warnings });
    expect(size).toBeLessThan(KVS_VALUE_LIMIT_BYTES);
    // The incident and the oldest comments survive; pages go first.
    expect(items[0].source).toBe('jira-issue');
    expect(items[1].ref).toBe('30000');
    expect(items.some((e) => e.source === 'confluence-page')).toBe(false);
    expect(warnings.map((w) => w.message)).toEqual([
      '15 least relevant Confluence pages omitted to stay within the 240 KiB storage limit',
      expect.stringMatching(/^\d+ newest comments omitted to stay within the 240 KiB storage limit$/),
    ]);
  });

  it('fitToBudget keeps everything when under budget', () => {
    const { items, warnings } = build(allOk());
    expect(items).toHaveLength(7);
    expect(warnings).toEqual([]);
  });

  it('fitToBudget drops least relevant pages first, then newest comments', () => {
    const d = (source: 'jira-issue' | 'jira-comment' | 'confluence-page', ref: string) => ({
      source, ref, url: '/x', title: ref, excerpt: 'x'.repeat(400),
    });
    const drafts = [d('jira-issue', 'I'), d('jira-comment', 'c1'), d('jira-comment', 'c2'), d('confluence-page', 'p1'), d('confluence-page', 'p2')];
    const one = Buffer.byteLength(JSON.stringify(drafts[1]), 'utf8') + 140;
    expect(fitToBudget(drafts, one * 4).drafts.map((x) => x.ref)).toEqual(['I', 'c1', 'c2', 'p1']);
    expect(fitToBudget(drafts, one * 2).drafts.map((x) => x.ref)).toEqual(['I', 'c1']);
  });
});

describe('adfToText', () => {
  it('renders inline nodes from attrs and separates blocks', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Impact' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'mention', attrs: { id: 'a', text: '@Lena' } },
            { type: 'text', text: ' see ' },
            { type: 'inlineCard', attrs: { url: 'https://status.example/x' } },
            { type: 'hardBreak' },
            { type: 'status', attrs: { text: 'MAJOR' } },
          ],
        },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }] }] },
      ],
    };
    expect(adfToText(doc)).toBe('Impact\n@Lena see https://status.example/x\n[MAJOR]\nitem');
  });

  it('accepts null and plain strings', () => {
    expect(adfToText(null)).toBe('');
    expect(adfToText('  plain  text ')).toBe('plain text');
  });
});

describe('Jira status category (statusCategory.key, language-independent)', () => {
  /** A site in Chinese: status names are localised, statusCategory.key is not. */
  const withStatus = (name: string, key?: string) => ({ name, ...(key ? { statusCategory: { key } } : {}) });
  const localised = (): RawEvidenceSources => {
    const raw = allOk();
    raw.issue = { ok: true, value: { ...incident, fields: { ...incident.fields, status: withStatus('開放', 'new') } } };
    const pay1 = linkedDetail('PAY-1', 'Auth gateway', '處理中', 'Gateway latency spike');
    const pay2 = linkedDetail('PAY-2', 'DB failover', '完成', 'Primary DB failover');
    pay1.fields.status = withStatus('處理中', 'indeterminate');
    pay2.fields.status = withStatus('完成', 'done');
    raw.linkedIssues = [
      { key: 'PAY-1', detail: { ok: true, value: pay1 } },
      { key: 'PAY-2', detail: { ok: true, value: pay2 } },
    ];
    return raw;
  };

  it('the incident and linked issues keep the status name and add statusCategory', () => {
    const { items } = build(localised());
    const byRef = Object.fromEntries(items.map((e) => [e.ref, e]));
    expect(byRef['NBOPS-1']).toMatchObject({ source: 'jira-issue', status: '開放', statusCategory: { key: 'new' } });
    expect(byRef['PAY-1']).toMatchObject({ status: '處理中', statusCategory: { key: 'indeterminate' } });
    expect(byRef['PAY-2']).toMatchObject({ status: '完成', statusCategory: { key: 'done' } });
    // comments and Confluence pages have no status
    expect(items.filter((e) => e.statusCategory).map((e) => e.ref)).toEqual(['NBOPS-1', 'PAY-1', 'PAY-2']);
  });

  it('no category, or the "undefined" category, stores none; the name is still kept', () => {
    const raw = localised();
    raw.linkedIssues[0].detail = { ok: true, value: { ...linkedDetail('PAY-1', 'Auth gateway', 'Triage', 'x') } };
    const pay2 = linkedDetail('PAY-2', 'DB failover', 'Odd', 'y');
    pay2.fields.status = withStatus('Odd', 'undefined');
    raw.linkedIssues[1].detail = { ok: true, value: pay2 };
    const { items } = build(raw);
    const linked = items.filter((e) => e.source === 'jira-linked-issue');
    expect(linked.map((e) => [e.status, e.statusCategory])).toEqual([
      ['Triage', undefined],
      ['Odd', undefined],
    ]);
  });

  it('statusCategory is not part of contentHash: the same content hashes the same with or without it', () => {
    const before = build(allOk()).items; // as collected before statusCategory was read
    const after = build(localised()).items;
    expect(after.map((e) => [e.id, e.contentHash])).toEqual(before.map((e) => [e.id, e.contentHash]));
    // a different status name or category does not change it either
    const done = localised();
    (done.issue as { value: JiraIssueResponse }).value.fields.status = withStatus('完成', 'done');
    expect(build(done).items[0].contentHash).toBe(after[0].contentHash);
    // the formula is unchanged: SHA-256 of "title\nexcerpt"
    expect(contentHash('NBOPS-1: Card payments declined', 'Declines since 09:05 UTC.')).toBe(
      '460e746be11c5d5b402137070fb48cbd439450d031689b16b3a4b16c29a63ca3',
    );
  });

  it('stored snapshots: without statusCategory (before this change) they still pass; a malformed one does not', () => {
    const old: EvidenceRecord = { collectedAt: AT, collectedBy: 'acc-1', items: build(allOk()).items, warnings: [] };
    expect(old.items.some((e) => 'statusCategory' in e)).toBe(false);
    expect(isEvidenceRecord(old)).toBe(true);
    expect(isEvidenceRecord(JSON.parse(JSON.stringify({ ...old, items: build(localised()).items })))).toBe(true);
    const bad = { ...old, items: [{ ...old.items[0], statusCategory: { key: 'finished' } }] };
    expect(isEvidenceRecord(bad)).toBe(false);
  });
});

describe("the app's own audit comments are not evidence", () => {
  const approval = approvalCommentText({
    label: 'Initial notification v1',
    versionId: 'v1',
    name: 'Muse Approver',
    at: '2026-12-12 12:58 UTC (13:58 CET)',
    hash: 'a'.repeat(64),
  });
  const submission = submissionCommentText({
    label: 'Initial notification v1',
    versionId: 'v1',
    name: 'Muse Approver',
    at: '2026-12-12 13:02 UTC (14:02 CET)',
    regulatorReference: 'BAFIN-2026-0001',
    submissionHash: 'b'.repeat(64),
  });

  it('recognises the approval and submission comments as the resolvers post them', () => {
    expect(isAuditComment(approval)).toBe(true);
    expect(isAuditComment(submission)).toBe(true);
  });

  it('keeps incident comments, including the demo timeline and comments that mention approval', () => {
    for (const text of demoComments(demoTimeline(new Date('2026-12-11T12:00:00Z')))) {
      expect(isAuditComment(text)).toBe(false);
    }
    expect(isAuditComment('Paging the payments on-call.')).toBe(false);
    expect(isAuditComment('DORA initial notification approved by Muse, submitting now.')).toBe(false);
    expect(isAuditComment(`FYI: ${approval}`)).toBe(false);
  });

  it('buildEvidence skips them; ids stay sequential and the other hashes are unchanged', () => {
    const before = build(allOk()).items;
    const raw = allOk();
    raw.comments = {
      ok: true,
      value: {
        ...comments,
        total: 4,
        comments: [
          ...comments.comments,
          { id: '20003', author: { displayName: 'Muse Approver' }, body: adf(approval), created: '2026-12-12T12:58:00.000+0000' },
          { id: '20004', author: { displayName: 'Muse Approver' }, body: adf(submission), created: '2026-12-12T13:02:00.000+0000' },
        ],
      },
    };
    const after = build(raw).items;
    expect(after.map((e) => [e.id, e.ref, e.contentHash])).toEqual(before.map((e) => [e.id, e.ref, e.contentHash]));
    expect(after.some((e) => /approved by|submitted to the regulator/.test(e.excerpt))).toBe(false);
  });
});
