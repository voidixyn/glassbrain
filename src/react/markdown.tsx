'use client';
/* glassbrain · a small markdown: the default renderer for long text in the detail panel
 *
 * Descriptions in data are often markdown copied from docs: paragraphs, lists, bold, inline code, links, images. Printed as is
 * as a string of `![…](…)` and `**…**` they look unfinished. This only knows this small set and produces React elements directly:
 * **no innerHTML**, so whatever HTML the data contains is only text, and no separate sanitizing is needed.
 *
 * Links:
 *   http(s): / mailto:   open in a new window
 *   `node:<id>`          a node in the graph: click to fly there (the host's linkify can rewrite references into this)
 *   relative paths       handed to `resolveUrl` to complete; if that fails only the text shows
 *   anything else (javascript: and the like) is not a link
 * Images likewise, only http(s) and relative paths that resolve; if loading fails they collapse, leaving no broken icon.
 *
 * A host with its own markdown component passes `renderText`, and this one is not used.
 */
import type { ReactNode } from 'react';

export interface MarkdownOptions {
  /** Relative URL → full URL. Return null = cannot resolve (link keeps only its text, image is not drawn). */
  resolveUrl?: (url: string) => string | null;
  /** A `node:<id>` link was clicked. */
  onNodeLink?: (id: string) => void;
}

const ABS = /^(https?:|mailto:)/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function href(url: string, o: MarkdownOptions): { kind: 'ext' | 'node'; url: string } | null {
  const u = url.trim();
  if (u.startsWith('node:')) return { kind: 'node', url: u.slice(5) };
  if (ABS.test(u)) return { kind: 'ext', url: u };
  if (SCHEME.test(u) || u.startsWith('//')) return null;
  const r = o.resolveUrl?.(u);
  return r && ABS.test(r) ? { kind: 'ext', url: r } : null;
}

/** Inline: images, links, inline code, bold, italic. One pass; whichever matches first wins. */
const INLINE = /\\(?<escaped>[!-/:-@\[-`{-~])|!\[(?<alt>[^\]]*)\]\((?<image>[^)\s]+)(?:\s+"[^"]*")?\)|\[(?<label>[^\]]+)\]\((?<link>[^)\s]+)(?:\s+"[^"]*")?\)|(?<!`)(?<ticks>`+)(?!`)(?<code>[\s\S]*?)(?<!`)\k<ticks>(?!`)|\*\*(?<bold>(?:\\.|[^*\\])+)\*\*|__(?<strong>[^_]+)__|\*(?<italic>[^*\s][^*]*)\*|_(?<em>[^_\s][^_]*)_/g;

function inline(text: string, o: MarkdownOptions, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0, i = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const k = `${key}.${i++}`;
    const token = m.groups!;
    if (token.escaped !== undefined) out.push(token.escaped);
    else if (token.image !== undefined) {
      const h = href(token.image, o);
      if (h?.kind === 'ext') {
        out.push(<img key={k} className="gb-md-img" src={h.url} alt={token.alt} loading="lazy"
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />);
      } else if (token.alt) out.push(<span key={k} className="gb-md-alt">{token.alt}</span>);
    } else if (token.link !== undefined) {
      const h = href(token.link, o);
      const label = inline(token.label, o, k);
      if (h?.kind === 'ext') out.push(<a key={k} href={h.url} target="_blank" rel="noreferrer noopener">{label}</a>);
      else if (h?.kind === 'node' && o.onNodeLink) {
        const id = h.url;
        out.push(<a key={k} href="#" className="gb-md-node" onClick={(e) => { e.preventDefault(); o.onNodeLink!(id); }}>{label}</a>);
      } else out.push(<span key={k}>{label}</span>);
    } else if (token.code !== undefined) {
      const value = token.code;
      out.push(<code key={k}>{/^ .* $/.test(value) && /[^ ]/.test(value) ? value.slice(1, -1) : value}</code>);
    } else if (token.bold !== undefined || token.strong !== undefined) out.push(<strong key={k}>{inline(token.bold ?? token.strong, o, k)}</strong>);
    else out.push(<em key={k}>{inline(token.italic ?? token.em, o, k)}</em>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Blocks: headings, lists, code blocks, quotes, paragraphs. Blank lines separate paragraphs. */
export function renderMarkdown(src: string, o: MarkdownOptions = {}): ReactNode {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  return <div className="gb-md">{renderBlocks(lines, o)}</div>;
}

function renderBlocks(lines: string[], o: MarkdownOptions): ReactNode[] {
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; indent: number; items: { label: string; body: string[] }[] } | null = null;
  let n = 0;
  const flushPara = () => {
    if (para.length) blocks.push(<p key={n++}>{inline(para.join(' '), o, `p${n}`)}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((it, j) => <li key={j}>{inline(it.label, o, `l${n}.${j}`)}{renderBlocks(it.body, o)}</li>);
    blocks.push(list.ordered ? <ol key={n++}>{items}</ol> : <ul key={n++}>{items}</ul>);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (list && (!t || line.startsWith(' '.repeat(list.indent)))) {
      list.items[list.items.length - 1].body.push(line.slice(list.indent));
      continue;
    }
    const fence = /^(`{3,})([^`]*)$/.exec(t);
    if (fence) {
      flushPara(); flushList();
      const body: string[] = [];
      const closing = new RegExp('^\\s{0,3}`{' + fence[1].length + ',}\\s*$');
      for (i++; i < lines.length && !closing.test(lines[i]); i++) body.push(lines[i]);
      blocks.push(<pre key={n++}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    if (!t) { flushPara(); flushList(); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(t);
    if (h) {
      flushPara(); flushList();
      blocks.push(<div key={n++} role="heading" aria-level={h[1].length} className={`gb-md-h gb-md-h${Math.min(h[1].length, 3)}`}>{inline(h[2], o, `h${n}`)}</div>);
      continue;
    }
    const li = /^([-*+]|\d+[.)])\s+(.*)$/.exec(t);
    if (li) {
      flushPara();
      const ordered = /\d/.test(li[1]);
      if (list && list.ordered !== ordered) flushList();
      const indent = line.length - line.trimStart().length + li[0].length - li[2].length;
      if (!list) list = { ordered, indent, items: [] };
      else list.indent = indent;
      list.items.push({ label: li[2], body: [] });
      continue;
    }
    if (t.startsWith('>')) {
      flushPara(); flushList();
      blocks.push(<blockquote key={n++}>{inline(t.replace(/^>\s?/, ''), o, `q${n}`)}</blockquote>);
      continue;
    }
    flushList();
    para.push(t);
  }
  flushPara(); flushList();
  return blocks;
}

/** Inline only (for list items and short fields). */
export function renderInline(src: string, o: MarkdownOptions = {}): ReactNode {
  return <>{inline(src, o, 'i')}</>;
}
