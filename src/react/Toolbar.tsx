'use client';
/* glassbrain · tools resident on the canvas
 *
 * Only three, placed by "when does someone need it":
 *   top left      search (`/` or ⌘K): find a thing and fly there.
 *                 layers (only for multi-layer graphs): which layer to look at; with stacking on, any layers stacked as 2.5D.
 *                 more ⋯: things rarely touched: only a certain source; "Add node / Add edge" when editable; "Relayout". Absent if empty. (Whether a kind of node or edge shows
 *                 belongs to the legend: toggle where you read the colors, see `GraphView.hiddenNodeKinds`.)
 *   bottom right  camera: zoom in, zoom out, fit to window.
 * Everything else (layout algorithm, boxes / lines, folding depth) is not here: those are decided by developers in code. "Relayout"
 * is in ⋯ because "try another arrangement" is the viewer's own business: a host with only a canvas and no other UI should have it too.
 *
 * No view state is held here: it reads view and every change goes out through callbacks. It only remembers purely UI things
 * like "is the dropdown open, which entry is picked".
 */
import { NodeDot, ObjectRef } from './ObjectRef';
import { useId, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { renderMarkdown } from './markdown';
import { checksText } from '../lint-report';
import type { GraphChecks, LayerSpec } from '../profile';
import { queryMarker, type GraphView } from '../view';
import { ScrollArea } from './ScrollArea';
import { useStrings } from './i18n';
import { I, Icon } from './icons';
import { usePanelPlacement } from './placement';

export const ALL_CONTROLS = ['search', 'layers', 'flow', 'issues', 'legend', 'detailPanel'] as const;
export type ControlId = (typeof ALL_CONTROLS)[number];

export interface SearchResult { id: string; label: string; path: string[]; kind?: string }


/** Bold the matched parts of a name: one glance at the list shows why each is there. What counts as a match is shared with search (`queryMarker`). */
function Hl({ text, re }: { text: string; re: RegExp | null }) {
  if (!re) return <>{text}</>;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0]) break; // do not spin in place when a regex can match the empty string
    out.push(text.slice(last, m.index), <mark key={m.index}>{m[0]}</mark>);
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

function ModeSwitch({ mode, layers, view, setView, busy }: Pick<ToolbarProps, 'layers' | 'view' | 'setView' | 'busy'> & {
  mode: 'flow' | 'planes';
}) {
  const t = useStrings();
  const flow = mode === 'flow';
  const pressed = !!view[mode];
  const label = flow ? t.flow ?? 'Flow view' : t.stack;
  const multi = layers.length > 1;
  const ids = layers.map(l => l.id);
  const on = new Set(view.layers ?? ids);
  const toggleMode = () => setView({ flow: flow && !pressed, planes: !flow && !pressed, layers: pressed ? null : view.layers });

  return <div className={`gb-mode-group gb-glass gb-raised gb-round${multi && pressed ? ' is-open' : ''}`} role="group" aria-label={label}>
    {multi && <div className="gb-layer-reveal" aria-hidden={!pressed}>
      <ScrollArea axis="x" className="gb-layer-track">
        {layers.map(l => {
          const selected = on.has(l.id);
          const last = selected && on.size === 1;
          return <button type="button" key={l.id} disabled={busy || !pressed || last} aria-pressed={selected}
            title={last ? l.label : t.stackLayer(l.label, selected)}
            onClick={() => setView({ layers: ids.filter(id => id === l.id ? !selected : on.has(id)) })}>{l.label}</button>;
        })}
      </ScrollArea>
    </div>}
    <button type="button" className="gb-mode" aria-label={label} title={flow ? label : t.stackTip(pressed)}
      aria-pressed={pressed} disabled={busy || (!flow && !multi)} onClick={toggleMode}>
      <span className="gb-tool-face"><Icon d={flow ? I.flow : I.stack} /></span>
    </button>
  </div>;
}

/** A popover that closes on an outside click or Esc, and flips to the side with room. */
const MENU_PLACE = { side: 'bottom', align: 'start' } as const;
const ISSUES_PLACE = { side: 'top', align: 'end' } as const;
function usePopover(prefer: typeof MENU_PLACE | typeof ISSUES_PLACE) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const placement = usePanelPlacement(open, ref, panelRef, prefer);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key); };
  }, [open]);
  return { open, setOpen, ref, panelRef, placement };
}

/* ── Search ──────────────────────────────────────────────────────────────── */
function SearchBox(p: {
  prefix?: ReactNode;
  query: string; setQuery: (q: string) => void;
  search: { results: SearchResult[]; total: number; elsewhere: { layer: string; label: string; count: number }[] } | null;
  colorOf: (id: string) => string | undefined;
  onPreview: (id: string | null) => void; onPick: (id: string) => void; onLayer: (layer: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const t = useStrings();
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  /** The entry being previewed (picked with arrow keys). Typing does not preview: flying on every keystroke is unusable. */
  const previewing = useRef(false);
  const results = p.search?.results ?? [];
  const open = focused && !!p.query.trim();
  const stopPreview = () => { if (previewing.current) { previewing.current = false; p.onPreview(null); } };
  useEffect(() => { setActive(0); stopPreview(); }, [p.query]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!open) stopPreview(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (d: number) => {
    if (!results.length) return;
    const i = (active + d + results.length) % results.length;
    setActive(i);
    previewing.current = true;
    p.onPreview(results[i].id);
  };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') {
      const r = results[active];
      if (r) { e.preventDefault(); previewing.current = false; p.onPick(r.id); e.currentTarget.blur(); }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (p.query) p.setQuery('');
      else (e.target as HTMLInputElement).blur();
    }
  };
  const q = p.query.trim();
  const marker = queryMarker(q);

  return (
    <div className="gb-search">
      <div className="gb-field gb-glass gb-raised gb-round">
        {p.prefix ?? <Icon d={I.search} />}
        <input
          ref={p.inputRef} value={p.query} spellCheck={false} aria-label={t.search} placeholder={t.search}
          title={t.searchTip}
          onChange={(e) => p.setQuery(e.target.value)}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onKeyDown={onKey}
        />
        {p.query
          ? <button className="gb-clear" aria-label={t.clearSearch} onMouseDown={(e) => e.preventDefault()} onClick={() => p.setQuery('')}><Icon d={I.clear} size={14} /></button>
          : !focused && <kbd>/</kbd>}
      </div>
      {open && (
        // Pressing the mouse in the list does not take focus: the dropdown closes as soon as the input blurs, and the click would miss.
        <div className="gb-drop gb-glass gb-raised gb-round" onMouseDown={(e) => e.preventDefault()}>
          {results.length > 0 ? (
            <ul role="listbox">
              {results.map((r, i) => (
                <li
                  key={r.id} role="option" aria-selected={i === active} className={i === active ? 'on' : ''}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => { previewing.current = false; p.onPick(r.id); p.inputRef.current?.blur(); }}
                >
                  <ObjectRef mark={<NodeDot color={p.colorOf(r.id)}/>} name={<Hl text={r.label} re={marker}/>} sub={r.path.join(' / ')}/>
                  {r.kind && <span className="gb-r-kind">{r.kind}</span>}
                </li>
              ))}
            </ul>
          ) : <div className="gb-drop-empty">{t.noMatch(q, !!p.search?.elsewhere.length)}</div>}
          {(p.search && p.search.total > results.length) || p.search?.elsewhere.length ? (
            <div className="gb-drop-foot">
              {p.search && p.search.total > results.length && <span>{t.moreResults(p.search.total - results.length)}</span>}
              {p.search?.elsewhere.map((e) => (
                <button key={e.layer} onClick={() => p.onLayer(e.layer)}>
                  {t.inLayer(e.label, e.count)} <Icon d={I.arrow} size={13} />
                </button>
              ))}
            </div>
          ) : null}
          {results.length > 0 && <div className="gb-drop-keys"><kbd>↑</kbd><kbd>↓</kbd> {t.keysBrowse} <kbd>↵</kbd> {t.keysPick} <kbd>esc</kbd> {t.keysClear}</div>}
        </div>
      )}
    </div>
  );
}

/* ── View ⋯: the rarely touched things ───────────────────────────────────────────── */
function ViewMenu(p: { children: ReactNode; foot: ReactNode }) {
  const t = useStrings();
  const pop = usePopover(MENU_PLACE);
  return (
    <div className="gb-menu" ref={pop.ref}>
      <button
        className="gb-icon-btn gb-glass gb-raised gb-round" aria-label={t.more} aria-expanded={pop.open}
        title={t.more} onClick={() => pop.setOpen(!pop.open)}
      ><span className="gb-tool-face"><Icon d={I.more} /></span></button>
      {pop.open && (
        <div
          ref={pop.panelRef} className="gb-panel gb-glass gb-raised gb-round" role="dialog"
          data-x={pop.placement?.align} data-y={pop.placement?.side}
          style={pop.placement
            ? { left: pop.placement.left, top: pop.placement.top, right: 'auto', bottom: 'auto' }
            : { visibility: 'hidden' }}
          // Close once chosen: an item clicked, or a value changed in a select. A popover is "go do one thing", and once done it should get out of the way.
          onClick={(e) => { if ((e.target as HTMLElement).closest('.gb-menu-item') && !(e.target as HTMLElement).closest('[data-menu-keep-open]')) pop.setOpen(false); }}
          onChange={(e) => { if ((e.target as HTMLElement).tagName === 'SELECT') pop.setOpen(false); }}
        >
          {p.children}
          <div className="gb-panel-foot">{p.foot}</div>
        </div>
      )}
    </div>
  );
}

export interface ToolbarProps {
  view: GraphView;
  setView: (patch: Partial<GraphView>) => void;
  layers: LayerSpec[];
  origins: string[];
  scope: { active: boolean; subtree?: string | null; origins?: string[] | null; label: string;
    change: (subtree: string | null, origins?: string[]) => void };
  stats: { nodes: number; edges: number };
  busy: boolean;
  controls: Partial<Record<ControlId, boolean>>;
  search: { results: SearchResult[]; total: number; elsewhere: { layer: string; label: string; count: number }[] } | null;
  colorOf: (id: string) => string | undefined;
  onPreview: (id: string | null) => void;
  onPick: (id: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** Only when editable: ⋯ gets "Add node / Add edge". */
  onAdd?: (what: 'node' | 'edge') => void;
  /** "Relayout" in ⋯: another arrangement of the same data. Without it the item is absent. */
  onRelayout?: () => void;
  /** "Re-structure" in ⋯: repair containment and ordering while preserving content. Without it the item is absent. */
  onRestructure?: () => void;
  restructureContent?: ReactNode;
}

export default function Toolbar(p: ToolbarProps) {
  const { view, setView, controls: { search = true, layers = true, flow = true } } = p;
  const t = useStrings();
  const originPick = p.origins.length > 1;
  const token = p.scope.active && <span className="gb-token" title={p.scope.subtree ?? p.scope.origins?.join(', ')}>
    <Icon d={p.scope.subtree ? I.tree : I.file} size={13}/><span>{p.scope.label}</span>
    <button type="button" aria-label={t.exitScope} title={t.exitScope} onClick={() => p.scope.change(null)}><Icon d={I.x} size={12}/></button>
  </span>;
  const modeProps = { view, setView, layers: layers ? p.layers : [], busy: p.busy };
  const hasMenu = !!(originPick || p.onAdd || p.onRelayout || p.onRestructure);
  const toolCount = Number(flow) + Number(layers) + Number(hasMenu);
  const showLayer = (l: string) => setView(view.planes || view.flow ? { layers: [...(view.layers ?? []), l] } : { layers: [l] });

  return (
    <div className="gb-bar" style={{ '--gb-tool-count': toolCount } as CSSProperties}>
      {!search && token}
      {search && (
        <SearchBox prefix={token || undefined}
          query={view.query ?? ''} setQuery={(q) => setView({ query: q })}
          search={p.search} colorOf={p.colorOf} onPreview={p.onPreview} onPick={p.onPick}
          onLayer={showLayer} inputRef={p.inputRef}
        />
      )}
      {toolCount > 0 && <div className="gb-tools">
        {flow && <ModeSwitch mode="flow" {...modeProps} />}
        {layers && <ModeSwitch mode="planes" {...modeProps} />}
        {hasMenu && (
          <ViewMenu foot={t.stats(p.stats.nodes, p.stats.edges)}>
            {originPick && (
              <div className="gb-panel-sec">
                <div className="gb-panel-h">{t.origins}</div>
                <div className="gb-select-wrap">
                  <select
                    className="gb-select" aria-label={t.origins} value={p.scope.origins?.length === 1 ? p.scope.origins[0] : ''}
                    onChange={(e) => p.scope.change(null, e.target.value ? [e.target.value] : undefined)}
                  >
                    <option value="">{t.allOrigins}</option>
                    {p.origins.map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                </div>
              </div>
            )}
            {p.onAdd && (
              <div className="gb-panel-sec gb-menu-list">
                <button className="gb-menu-item" onClick={() => p.onAdd!('node')} disabled={p.busy}>{t.addNode}</button>
                <button className="gb-menu-item" onClick={() => p.onAdd!('edge')} disabled={p.busy}>{t.addEdge}</button>
              </div>
            )}
            {(p.onRelayout || p.onRestructure) && (
              <div className="gb-panel-sec gb-menu-list">
                {p.onRelayout && <button className="gb-menu-item" onClick={p.onRelayout} disabled={p.busy}>{t.relayout}</button>}
                {p.onRestructure && <button className="gb-menu-item" data-menu-keep-open={p.restructureContent ? true : undefined} onClick={p.onRestructure} disabled={p.busy}>{p.scope.active ? t.restructureFull : t.restructure}</button>}
                {p.restructureContent}
              </div>
            )}
          </ViewMenu>
        )}
      </div>}
    </div>
  );
}

/* ── Bottom right: the camera, plus the validation badge ─────────────────────────────────────────── */

function MarkdownReport({ text, actions }: { text: string; actions?: ReactNode }) {
  return <div onCopy={event => {
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
    if (range.toString() === event.currentTarget.textContent) {
      event.clipboardData.setData('text/plain', text);
      event.preventDefault();
    }
  }}>{actions ? <>
    <div className="gb-report-header"><b>{text.split('\n',1)[0].replace(/^# /,'')}</b><span>{actions}</span></div>
    {renderMarkdown(text.slice(text.indexOf('\n')+1))}
  </> : renderMarkdown(text)}</div>;
}

function Issues({ checks, report, actions }: { checks: GraphChecks; report?: string; actions?: ReactNode }) {
  const t = useStrings();
  const panelId = useId();
  const pop = usePopover(ISSUES_PLACE);
  const countCategories = (rows: GraphChecks['lint']) => new Set(rows.map(i => i.level + ':' + i.kind)).size;
  const lintGroups = countCategories(checks.lint);
  const reviewGroups = checks.review && countCategories(checks.review);
  const groups = lintGroups + (reviewGroups ?? 0);
  const issues = checks.review ? checks.lint.concat(checks.review) : checks.lint;
  const errors = issues.filter(i => i.level === 'error').length;
  const warns = issues.filter(i => i.level === 'warn').length;
  const infos = issues.length - errors - warns;
  const summary = [t.issuesTitle(errors, warns, infos, groups), t.issuesTip(errors, warns, infos)].filter(Boolean).join(' · ');
  const title = reviewGroups === undefined ? summary : summary + '\n' + t.issuesBySource(reviewGroups, lintGroups);
  return (
    <div className="gb-menu" ref={pop.ref}>
      <button
        className="gb-icon-btn gb-glass gb-raised gb-round" onClick={() => pop.setOpen(!pop.open)} aria-expanded={pop.open}
        aria-haspopup="dialog" aria-controls={pop.open ? panelId : undefined} title={title} aria-label={title}
      >
        <span className="gb-tool-face" aria-hidden="true">
          <Icon d={I.checks} size={18} />
          {groups > 0 && <span className="gb-check-badge">{groups > 99 ? '99+' : groups}</span>}
        </span>
      </button>
      {pop.open && (
        <div
          ref={pop.panelRef} id={panelId} className="gb-panel gb-glass gb-raised gb-round gb-issues" role="dialog" aria-label={title}
          data-x={pop.placement?.align} data-y={pop.placement?.side}
          style={pop.placement
            ? { left: pop.placement.left, top: pop.placement.top, right: 'auto', bottom: 'auto' }
            : { visibility: 'hidden' }}
        >
          <ScrollArea className="gb-issues-body"><MarkdownReport text={checksText(checks, report)} actions={checks.review ? undefined : actions} /></ScrollArea>
        </div>
      )}
    </div>
  );
}

export function ZoomDock(p: {
  onZoom: (dir: 1 | -1) => void; onFit: () => void;
  checks?: GraphChecks; report?: string; actions?: ReactNode;
}) {
  const t = useStrings();
  const checks = p.checks;
  const showChecks = checks && (checks.lint.length > 0 || checks.review !== undefined || !!p.report);
  return (
    <div className="gb-dock">
      {showChecks && <Issues checks={checks} report={p.report} actions={p.actions} />}
      <div className="gb-group gb-glass gb-raised gb-round" title={t.cameraTip}>
        <button aria-label={t.zoomOut} title={t.zoomOut} onClick={() => p.onZoom(-1)}><Icon d={I.minus} /></button>
        <button aria-label={t.zoomIn} title={t.zoomIn} onClick={() => p.onZoom(1)}><Icon d={I.plus} /></button>
        <button aria-label={t.fit} title={t.fit} onClick={p.onFit}><Icon d={I.fit} /></button>
      </div>
    </div>
  );
}
