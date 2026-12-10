/**
 * Atlassian Document Format (ADF) -> plain text.
 *
 * Jira REST v3 returns issue descriptions and comment bodies as ADF JSON, not
 * strings. This walks the tree and keeps readable text: block nodes end with
 * a newline, inline nodes that carry their text in attrs (mention, emoji,
 * status, date, inlineCard) are rendered from those attrs, and anything
 * unknown contributes its children's text. Pure, no dependencies.
 */

export interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
}

const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'listItem',
  'tableRow',
  'panel',
  'rule',
  'mediaSingle',
  'decisionItem',
  'taskItem',
  'expand',
  'nestedExpand',
]);

function attr(node: AdfNode, name: string): string | undefined {
  const v = node.attrs?.[name];
  return typeof v === 'string' ? v : undefined;
}

function walk(node: AdfNode | null | undefined, out: string[]): void {
  if (!node || typeof node !== 'object') return;
  switch (node.type) {
    case 'text':
      out.push(node.text ?? '');
      return;
    case 'hardBreak':
      out.push('\n');
      return;
    case 'mention':
      out.push(attr(node, 'text') ?? '@user');
      return;
    case 'emoji':
      out.push(attr(node, 'text') ?? attr(node, 'shortName') ?? '');
      return;
    case 'status':
      out.push(`[${attr(node, 'text') ?? ''}]`);
      return;
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      out.push(attr(node, 'url') ?? '');
      if (node.type !== 'inlineCard') out.push('\n');
      return;
    case 'date': {
      const ts = Number(attr(node, 'timestamp'));
      out.push(Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : '');
      return;
    }
    case 'tableCell':
    case 'tableHeader':
      for (const child of node.content ?? []) walk(child, out);
      out.push(' | ');
      return;
    default:
      for (const child of node.content ?? []) walk(child, out);
      if (node.type && BLOCK_TYPES.has(node.type)) out.push('\n');
  }
}

/** Plain text of an ADF document (or a plain string, passed through). Whitespace normalised. */
export function adfToText(doc: unknown): string {
  if (doc === null || doc === undefined) return '';
  if (typeof doc === 'string') return normalise(doc);
  const out: string[] = [];
  walk(doc as AdfNode, out);
  return normalise(out.join(''));
}

function normalise(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
