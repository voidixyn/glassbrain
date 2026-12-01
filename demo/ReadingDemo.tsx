import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { renderInline, renderMarkdown, type GraphModel } from 'glassbrain';
import { pageHtml } from '../cli/html';
import type { Payload } from '../cli/viewer';
import { ScrollArea, updateScrollFades } from '../src/react/ScrollArea';

export interface GraphStats { words: number; nodes: number; parentLinks: number; edges: number }
interface RecordedTurn { prompt: string; reply: string }
interface ReadingTurn {
  graphTurn: RecordedTurn; markdownTurn: RecordedTurn;
  file: string; markdown: string; html: string; words: number;
}
export interface ReadingCopy {
  turns: ReadingTurn[]; graphModel: string; markdownModel: string;
  graphName: string; graph: Payload; graphStats: Record<string, GraphStats>;
}
type Language = 'en' | 'zh';

export function runLabel(model: string, lang: Language) {
  const name = model === 'deepseek/deepseek-flash' ? 'DeepSeek Flash' : model;
  return name + (lang === 'zh' ? ' · 英文运行' : ' · English run');
}

export function PromptText({ text }: { text: string }) {
  const newline = text.indexOf('\n');
  return <>{newline >= 0 && <span className="task-prefix">{renderInline(text.slice(0, newline))}</span>}
    <span className="task-body">{renderInline(text.slice(newline + 1))}</span></>;
}

export function FormatSwitch({ graph, toggle, lang }: { lang: Language; graph: boolean; toggle: () => void }) {
  return <button type="button" className="format-switch" role="switch" aria-checked={graph}
    aria-label={lang === 'zh' ? '使用 npx glassbrain' : 'Using npx glassbrain'} onClick={toggle}>
    <span>{lang === 'zh' ? '使用' : 'Using'} <code>npx glassbrain</code></span><i aria-hidden="true" />
  </button>;
}

function CountHelp({ graph, zh }: { graph: boolean; zh: boolean }) {
  const [open, setOpen] = useState(false);
  const explanation = graph
    ? (zh ? '将当前图谱的内容、顺序、包含和依赖等关系写成 Markdown，再统计可读词数。'
      : 'Counts words in the graph’s Markdown rendering, where reading order, containment and dependencies are written out.')
    : (zh ? '统计这份 Markdown 文档中的可读词数。' : 'Counts the readable words in this Markdown document.');
  return <span className="count-help"
    onPointerEnter={e => { if (e.pointerType === 'mouse') setOpen(true); }}
    onPointerLeave={e => { if (e.pointerType === 'mouse') setOpen(false); }}
    onBlur={() => setOpen(false)} onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>
    <button type="button" aria-describedby="word-count-help"
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setOpen(true); }} onClick={() => setOpen(true)}>
      {zh ? '可读信息' : 'Readable information'}<sup aria-hidden="true">*</sup>
    </button>
    <span id="word-count-help" role="tooltip" hidden={!open}>{explanation}</span>
  </span>;
}

export function Conversation({ lang, copy, graph, turn, name, stats, brain, save }: {
  lang: Language; copy: ReadingCopy; graph: boolean; turn: ReadingTurn; name: string; stats: GraphStats; brain: ReactNode; save: () => void;
}) {
  const zh = lang === 'zh';
  const format = graph ? 'graph' : 'markdown';
  return <section className="card conversation" data-on={graph}>
    <ScrollArea className="card-body" tabIndex={0}>
      <div className="chat-thread">
        {copy.turns.map((entry, i) => <Fragment key={format + i}>
          <div className="chat-turn user-turn">
            <small>{zh ? '用户' : 'User'}</small>
            <div className="chat-bubble" lang="en">
              <PromptText text={(graph ? entry.graphTurn : entry.markdownTurn).prompt} />
            </div>
          </div>
          <div className="chat-turn agent-turn">
            <small>{runLabel(graph ? copy.graphModel : copy.markdownModel, lang)}</small>
            <div className="chat-bubble" lang="en">
              <ScrollArea className="chat-reply-scroll" tabIndex={0}>{renderMarkdown((graph ? entry.graphTurn : entry.markdownTurn).reply)}</ScrollArea>
            </div>
          </div>
        </Fragment>)}
        <div className="chat-delivery">
          <button type="button" className="tile on" onClick={save} title={zh ? '下载文件' : 'Download file'}>
            <span className="tile-i">{graph ? brain : <b>MD</b>}</span>
            <span className="tile-n">{name}</span>
          </button>
          <p className="chat-count"><CountHelp graph={graph} zh={zh} /><br />
            <strong aria-live="polite">{(graph ? stats.words : turn.words).toLocaleString(lang)} {zh ? '词' : 'words'}</strong>
            {graph && <small>{zh
              ? `${stats.nodes} 个节点 · ${stats.parentLinks} 条包含关系 · ${stats.edges} 条语义边`
              : `${stats.nodes} nodes · ${stats.parentLinks} parent links · ${stats.edges} semantic edges`}</small>}
          </p>
        </div>
      </div>
    </ScrollArea>
  </section>;
}

export function MarkdownFile({ copy, index, select, lang, save }: {
  copy: ReadingCopy; index: number; select: (index: number) => void; lang: Language; save: () => void;
}) {
  const article = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const entry = copy.turns[index];
  const editionNames = lang === 'zh' ? ['初稿', '修订稿'] : ['Original draft', 'Revised draft'];
  const markup = useMemo(() => ({ __html: entry.html }), [entry.html]);
  useLayoutEffect(() => {
    scroll.current?.scrollTo(0, 0);
    const root = article.current!;
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) updateScrollFades(entry.target as HTMLElement);
    });
    for (const block of root.querySelectorAll<HTMLElement>('pre, table')) {
      block.dataset.gbScroll = 'x';
      observer.observe(block);
    }
    const onScroll = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.dataset.gbScroll === 'x') updateScrollFades(e.target);
    };
    root.addEventListener('scroll', onScroll, true);
    return () => {
      observer.disconnect();
      root.removeEventListener('scroll', onScroll, true);
    };
  }, [markup]);
  return <div className="document-pane">
    <header>{copy.turns.length > 1
      ? <select aria-label={lang === 'zh' ? '文档版本' : 'Document version'} value={index} onChange={e => select(Number(e.target.value))}>
        {copy.turns.map((t, i) => <option key={t.file} value={i}>{editionNames[i] ?? t.file}</option>)}</select>
      : <span>{entry.file}</span>}<button type="button" className="link" onClick={save}>{lang === 'zh' ? '下载 .md' : 'Download .md'}</button></header>
    <ScrollArea className="document-scroll" viewportRef={scroll} tabIndex={0}><article lang="en" ref={article} dangerouslySetInnerHTML={markup} /></ScrollArea>
  </div>;
}

export function graphFile(copy: ReadingCopy, version: string, bridge = '') {
  const at = copy.graph.versions.findIndex(v => v.name === version);
  const index = at < 0 ? copy.graph.start.at : at;
  const start = { compare: index > 0 && copy.graph.start.compare, at: index };
  return pageHtml({ ...copy.graph, start }, bridge + window.__GB_VIEWER_JS__);
}

export function GraphFile({ copy, version, dark, onPass }: {
  copy: ReadingCopy; version: string; dark: boolean;
  onPass: (name: string, model: GraphModel, profile: Payload['profile']) => void;
}) {
  // Pass changes inside this mounted file update the host count without reloading the iframe.
  const [opening] = useState(version);
  const srcDoc = useMemo(() => graphFile(copy, opening,
    `window.__glassbrainHost = {
      snapshot(...args) { window.frameElement?.onGlassbrainSnapshot?.(...args); },
      followTheme(update) {
        const frame = window.frameElement;
        const sync = () => update(frame.dataset.theme === 'dark');
        const observer = new MutationObserver(sync);
        observer.observe(frame, { attributes: true, attributeFilter: ['data-theme'] });
        sync();
        return () => observer.disconnect();
      }
    };\n`), [copy, opening]);
  return <iframe className="graph-document" title={copy.graphName} srcDoc={srcDoc}
    data-theme={dark ? 'dark' : 'light'} style={{ colorScheme: dark ? 'dark' : 'light' }} ref={el => { if (el) Object.assign(el, { onGlassbrainSnapshot: onPass }); }} />;
}
