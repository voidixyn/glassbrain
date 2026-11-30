import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { renderInline, renderMarkdown, type GraphModel } from 'glassbrain';
import { pageHtml } from '../cli/html';
import type { Payload } from '../cli/viewer';
import { ScrollArea, updateScrollFades } from '../src/react/ScrollArea';

export interface GraphStats { words: number; nodes: number; parentLinks: number; edges: number }
export interface ReadingCopy {
  on: string; off: string; task: string; mdPrefix: string; graphPrefix: string; markdown: string; html: string; words: number;
  graphName: string; markdownName: string;
  graph: Payload; graphStats: Record<string, GraphStats>;
}
type Language = 'en' | 'zh';
export function FormatSwitch({ graph, toggle }: { graph: boolean; toggle: () => void }) {
  return <button type="button" className="format-switch" role="switch" aria-checked={graph}
    aria-label="Using npx glassbrain" onClick={toggle}>
    <span>Using <code>{'`npx glassbrain`'}</code></span><i aria-hidden="true" />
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

export function Conversation({ lang, copy, graph, name, stats, brain, save }: {
  lang: Language; copy: ReadingCopy; graph: boolean; name: string; stats: GraphStats; brain: ReactNode; save: () => void;
}) {
  const zh = lang === 'zh';
  const format = graph ? 'graph' : 'markdown';
  return <section className="card conversation" data-on={graph}>
    <ScrollArea className="card-body" tabIndex={0}>
      <div className="chat-thread">
        <div className="chat-turn user-turn">
          <small>{zh ? '用户' : 'User'}</small>
          <div className="chat-bubble">
            <span className="task-prefix-slot">
              <span aria-hidden="true">{graph ? copy.mdPrefix : renderInline(copy.graphPrefix)}</span>
              <span className="task-prefix" key={format}>{graph ? renderInline(copy.graphPrefix) : copy.mdPrefix}</span>
            </span>{' '}
            <span className="task-body">{copy.task}</span>
          </div>
        </div>
        <Fragment key={format}>
          <div className="chat-turn agent-turn">
            <small>DeepSeek · {graph ? (zh ? '图谱编写' : 'graph authoring') : (zh ? '文档编写' : 'document authoring')}</small>
            <div className="chat-bubble">
              <ScrollArea className="chat-reply-scroll" tabIndex={0}>{renderMarkdown(graph ? copy.on : copy.off)}</ScrollArea>
            </div>
          </div>
          <div className="chat-delivery">
            <button type="button" className="tile on" onClick={save} title={zh ? '下载文件' : 'Download file'}>
              <span className="tile-i">{graph ? brain : <b>MD</b>}</span>
              <span className="tile-n">{name}</span>
            </button>
            <p className="chat-count"><CountHelp graph={graph} zh={zh} /><br />
              <strong aria-live="polite">{(graph ? stats.words : copy.words).toLocaleString(lang)} {zh ? '词' : 'words'}</strong>
              {graph && <small>{zh
                ? `${stats.nodes} 个节点 · ${stats.parentLinks} 条包含关系 · ${stats.edges} 条语义边`
                : `${stats.nodes} nodes · ${stats.parentLinks} parent links · ${stats.edges} semantic edges`}</small>}
            </p>
          </div>
        </Fragment>
      </div>
    </ScrollArea>
  </section>;
}

export function MarkdownFile({ copy, name, lang, save }: {
  copy: ReadingCopy; name: string; lang: Language; save: () => void;
}) {
  const article = useRef<HTMLElement>(null);
  const markup = useMemo(() => ({ __html: copy.html }), [copy.html]);
  useLayoutEffect(() => {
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
    <header><span>{name}</span><button type="button" className="link" onClick={save}>{lang === 'zh' ? '下载 .md' : 'Download .md'}</button></header>
    <ScrollArea className="document-scroll" tabIndex={0}><article ref={article} dangerouslySetInnerHTML={markup} /></ScrollArea>
  </div>;
}

export function graphFile(copy: ReadingCopy, version: string, bridge = '') {
  const at = copy.graph.versions.findIndex(v => v.name === version);
  const start = { compare: false, at: at < 0 ? copy.graph.versions.length - 1 : at };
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
