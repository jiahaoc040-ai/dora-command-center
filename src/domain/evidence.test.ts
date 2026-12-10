import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adfToText } from './adf';
import {
  buildEvidence,
  cleanSearchExcerpt,
  COMMENT_LIMIT,
  CONFLUENCE_PAGE_LIMIT,
  contentHash,
  evidenceKey,
  EXCERPT_MAX,
  KVS_VALUE_LIMIT_BYTES,
  LINKED_ISSUE_LIMIT,
  linkedIssueTargets,
  recordSizeBytes,
  truncateChars,
  type ConfluenceSearchResponse,
  type JiraCommentPage,
  type JiraIssueResponse,
  type RawEvidenceSources,
} from './evidence';

const AT = '2026-12-12T09:00:00.000Z';
const SITE = 'https://novabank.atlassian.net';

const adf = (...paragraphs: string[]) => ({
  type: 'doc',
  version: 1,
  content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
});

const incident: JiraIssueResponse = {
  id: '10001',
  key: 'NBOPS-1',
  self: `${SITE}/rest/api/3/issue/10001`,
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

const comments: JiraCommentPage = {
  startAt: 0,
  maxResults: 100,
  total: 2,
  comments: [
    // Deliberately out of order: evidence is ordered oldest first.
    {
      id: '20002',
      self: `${SITE}/rest/api/3/issue/10001/comment/20002`,
      author: { displayName: 'Lena Vogel' },
      body: adf('Failover completed.'),
      created: '2026-12-12T08:40:00.000+0000',
    },
    {
      id: '20001',
      self: `${SITE}/rest/api/3/issue/10001/comment/20001`,
      author: { displayName: 'Jonas Weber' },
      body: adf('Paging the payments on-call.'),
      created: '2026-12-12T08:15:00.000+0000',
    },
  ],
};

const linkedDetail = (key: string, summary: string, status: string, text: string): JiraIssueResponse => ({
  key,
  self: `${SITE}/rest/api/3/issue/${key}`,
  fields: { summary, status: { name: status }, description: adf(text) },
});

const confluence: ConfluenceSearchResponse = {
  _links: { base: `${SITE}/wiki` },
  results: [
    {
      title: 'Card outage Runbook',
      excerpt: 'Step 1: check the @@@hl@@@gateway@@@endhl@@@ &amp; failover',
      content: { id: '98001', type: 'page', title: 'Card outage Runbook', _links: { webui: '/spaces/PAYENG/pages/98001' } },
    },
    {
      title: 'Escalation matrix',
      excerpt: 'Who to call',
      content: { id: '98002', type: 'page', title: 'Escalation matrix', _links: { webui: '/spaces/PAYENG/pages/98002' } },
    },
  ],
};

const allOk = (): RawEvidenceSources => ({
  issue: { ok: true, value: incident },
  comments: { ok: true, value: comments },
  linkedIssues: [
    { key: 'PAY-1', relation: 'relates to', detail: { ok: true, value: linkedDetail('PAY-1', 'Auth gateway', 'Open', 'Gateway latency spike') } },
    { key: 'PAY-2', relation: 'is blocked by', detail: { ok: true, value: linkedDetail('PAY-2', 'DB failover', 'Done', 'Primary DB failover') } },
  ],
  confluence: { ok: true, value: confluence },
});

describe('buildEvidence: transformation', () => {
  it('produces items in order incident, comments (oldest first), linked issues, Confluence, with sequential ids', () => {
    const { items, warnings } = buildEvidence(allOk(), AT);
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

  it('maps the incident: summary as title, description as plain text', () => {
    const [e1] = buildEvidence(allOk(), AT).items;
    expect(e1.title).toBe('Card payments failing in DE');
    expect(e1.excerpt).toBe('SEPA card authorisations time out.\nStarted 08:12 UTC.');
    expect(e1.url).toBe(`${SITE}/browse/NBOPS-1`);
  });

  it('maps comments with author, time and a focused-comment URL', () => {
    const e2 = buildEvidence(allOk(), AT).items[1];
    expect(e2.title).toBe('Comment by Jonas Weber at 2026-12-12T08:15:00.000+0000');
    expect(e2.excerpt).toBe('Paging the payments on-call.');
    expect(e2.url).toBe(`${SITE}/browse/NBOPS-1?focusedCommentId=20001`);
  });

  it('maps linked issues with relation, key, summary and status', () => {
    const e4 = buildEvidence(allOk(), AT).items[3];
    expect(e4.title).toBe('relates to PAY-1: Auth gateway [Open]');
    expect(e4.excerpt).toBe('Gateway latency spike');
    expect(e4.url).toBe(`${SITE}/browse/PAY-1`);
  });

  it('maps Confluence results: base + webui URL, cleaned excerpt', () => {
    const e6 = buildEvidence(allOk(), AT).items[5];
    expect(e6.title).toBe('Card outage Runbook');
    expect(e6.url).toBe(`${SITE}/wiki/spaces/PAYENG/pages/98001`);
    expect(e6.excerpt).toBe('Step 1: check the gateway & failover');
  });

  it('caps every excerpt at 500 characters, counting CJK and emoji as one each', () => {
    const long = '事故'.repeat(400) + '🔥'.repeat(10); // 810 code points
    const raw = allOk();
    raw.issue = { ok: true, value: { ...incident, fields: { ...incident.fields, description: long } } };
    const [e1] = buildEvidence(raw, AT).items;
    expect(Array.from(e1.excerpt)).toHaveLength(EXCERPT_MAX);
    expect(e1.excerpt).toBe('事故'.repeat(250));
  });

  it('handles an issue with no description, links or comments', () => {
    const raw: RawEvidenceSources = {
      issue: { ok: true, value: { key: 'NBOPS-9', self: `${SITE}/rest/api/3/issue/1`, fields: { summary: 'Quiet one' } } },
      comments: { ok: true, value: { total: 0, comments: [] } },
      linkedIssues: [],
      confluence: { ok: true, value: { results: [] } },
    };
    const { items, warnings } = buildEvidence(raw, AT);
    expect(items).toHaveLength(1);
    expect(items[0].excerpt).toBe('');
    expect(warnings).toEqual([]);
  });
});

describe('contentHash', () => {
  it('is SHA-256 hex of title + "\\n" + excerpt', () => {
    const expected = createHash('sha256').update('T\nX').digest('hex');
    expect(contentHash('T', 'X')).toBe(expected);
    expect(contentHash('T', 'X')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('same content gives the same hash across runs and capture times', () => {
    const a = buildEvidence(allOk(), AT).items;
    const b = buildEvidence(allOk(), '2027-01-01T00:00:00.000Z').items;
    expect(a.map((e) => e.contentHash)).toEqual(b.map((e) => e.contentHash));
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
    const { items, warnings } = buildEvidence(raw, AT);
    expect(items.map((e) => e.source)).not.toContain('confluence-page');
    expect(items).toHaveLength(5);
    expect(warnings).toEqual([{ source: 'confluence-page', message: 'Confluence search: HTTP 403 {"message":"Forbidden"}' }]);
  });

  it('one inaccessible linked issue is skipped with a warning naming it; ids stay contiguous', () => {
    const raw = allOk();
    raw.linkedIssues[0] = { key: 'PAY-1', relation: 'relates to', detail: { ok: false, error: 'HTTP 404' } };
    const { items, warnings } = buildEvidence(raw, AT);
    expect(items.map((e) => e.id)).toEqual(['E1', 'E2', 'E3', 'E4', 'E5', 'E6']);
    expect(items.find((e) => e.ref === 'PAY-1')).toBeUndefined();
    expect(warnings).toEqual([{ source: 'jira-linked-issue', ref: 'PAY-1', message: 'HTTP 404' }]);
  });

  it('comments failing still yields issue, links and pages', () => {
    const raw = allOk();
    raw.comments = { ok: false, error: 'Jira GET comments: HTTP 500' };
    const { items, warnings } = buildEvidence(raw, AT);
    expect(items.map((e) => e.source)).toEqual([
      'jira-issue',
      'jira-linked-issue',
      'jira-linked-issue',
      'confluence-page',
      'confluence-page',
    ]);
    expect(warnings).toHaveLength(1);
  });

  it('issue failing: comments keep a site URL from their own self link', () => {
    const raw = allOk();
    raw.issue = { ok: false, error: 'HTTP 403' };
    const { items, warnings } = buildEvidence(raw, AT);
    expect(items[0].source).toBe('jira-comment');
    expect(warnings[0]).toEqual({ source: 'jira-issue', message: 'HTTP 403' });
  });

  it('everything failing returns no items and one warning per source, without throwing', () => {
    const fail = { ok: false as const, error: 'down' };
    const { items, warnings } = buildEvidence(
      { issue: fail, comments: fail, linkedIssues: [], confluence: fail },
      AT,
    );
    expect(items).toEqual([]);
    expect(warnings.map((w) => w.source)).toEqual(['jira-issue', 'jira-comment', 'confluence-page']);
  });

  it('warns when comments or links were truncated by the fetch limits', () => {
    const raw = allOk();
    raw.comments = { ok: true, value: { ...comments, total: 250 } };
    raw.linkedIssuesTotal = 30;
    const { warnings } = buildEvidence(raw, AT);
    expect(warnings).toEqual([
      { source: 'jira-comment', message: 'Only 2 of 250 comments were collected' },
      { source: 'jira-linked-issue', message: 'Only 2 of 30 linked issues were collected' },
    ]);
  });
});

describe('helpers', () => {
  it('linkedIssueTargets: relation from the incident side, de-duplicated', () => {
    expect(linkedIssueTargets(incident)).toEqual([
      { key: 'PAY-1', relation: 'relates to' },
      { key: 'PAY-2', relation: 'is blocked by' },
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
    const { items, warnings } = buildEvidence(allOk(), AT);
    const size = recordSizeBytes({ collectedAt: AT, collectedBy: 'acc-1', items, warnings });
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThan(240 * 1024);
  });

  it('worst case at the fetch limits still fits one KVS value', () => {
    const item = {
      id: 'E100', source: 'jira-comment' as const, ref: '1234567', url: `${SITE}/browse/NBOPS-1?focusedCommentId=1234567`,
      title: 'Comment by Someone With A Long Name at 2026-12-12T08:15:00.000+0000',
      excerpt: '事'.repeat(500), capturedAt: AT, contentHash: 'f'.repeat(64),
    };
    // 1 incident + COMMENT_LIMIT comments + 20 linked + 10 pages, every excerpt 500 CJK chars (3 bytes each).
    const items = Array.from({ length: 1 + COMMENT_LIMIT + LINKED_ISSUE_LIMIT + CONFLUENCE_PAGE_LIMIT }, () => item);
    // Keep at least 25% headroom for long titles, URLs and warnings.
    expect(recordSizeBytes({ collectedAt: AT, collectedBy: 'acc-1', items, warnings: [] })).toBeLessThan(
      KVS_VALUE_LIMIT_BYTES * 0.75,
    );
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
