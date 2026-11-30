'use client';
/* glassbrain · legend: what each thing on the graph is, and the entry point to its look
 *
 * It sits at the bottom left of the canvas. Each entry is "this class": a mark (same shape and color as on the graph, read from the graph), a name, a count. Resting on an entry
 * (or clicking, tapping, Enter) pops this class's panel: visibility toggle, color, size multiplier, one row; while the panel is open this class
 * lights up on the graph. The action that changes the result (toggling, picking a color) closes the panel and clears the highlight, so what you see is the result.
 *
 * Each piece of state has its own owner:
 *   which classes are hidden   the view (`GraphView.hiddenNodeKinds / hiddenEdgeKinds`): "what to look at"
 *   color / size               the look (`GraphLook`): "how I like it drawn", layered over the profile's palette without changing the profile
 *   which class lights up      the legend's own transient state, handed to the canvas as emphasis
 *
 * Kind names come from the data (`profile.kindLabels`, else the kind itself); the two entries without a kind (nodes with no color
 * configured, containment edges) and the change categories in compare mode use the library's own strings (`strings`); longer explanations are in tooltips.
 */
import { kindTable } from '../profile';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { GraphDelta, ChangeKind } from '../diff';
import { cls } from '../elements';
import type { GraphModel } from '../model';
import { shapeOf, type Shape } from '../paint';
import type { GraphProfile } from '../profile';
import { DIFF_COLORS, PAST_KINDS, defaultNodeColor, skeletonColor, themeColor, untheme, type GraphTheme } from '../style';
import { ScrollArea } from './ScrollArea';
import { useStrings } from './i18n';
import { I, Icon } from './icons';
import { EdgeMark } from './EdgeMark';
import { usePanelPlacement } from './placement';

/**
 * The look the viewer changed, layered over the profile (anything not set follows the profile). Colors are stored **as the light-background version** (see
 * `themeColor` / `untheme`), one copy shared by light and dark themes. `skeleton` changes the skeleton color (`theme.skeleton`).
 */
export interface GraphLook {
  skeleton?: string | null;
  nodePalette?: Record<string, string>;
  edgePalette?: Record<string, string>;
  nodeSize?: Record<string, number>;
  edgeWidth?: Record<string, number>;
}

/** profile + look overrides → the effective one. With no overrides it returns as is (same reference). */
export function applyLook(profile: GraphProfile, look: GraphLook | null | undefined): GraphProfile {
  if (!look || !(look.nodePalette || look.edgePalette || look.nodeSize || look.edgeWidth)) return profile;
  return {
    ...profile,
    nodePalette: kindTable(profile.nodePalette, look.nodePalette),
    edgePalette: kindTable(profile.edgePalette, look.edgePalette),
    nodeSize: kindTable(profile.nodeSize, look.nodeSize),
    edgeWidth: kindTable(profile.edgeWidth, look.edgeWidth),
  };
}

const isEmptyLook = (l: GraphLook) =>
  !l.skeleton && ![l.nodePalette, l.edgePalette, l.nodeSize, l.edgeWidth].some((m) => m && Object.keys(m).length);

function tally(model: GraphModel, profile: GraphProfile) {
  const nodes: Record<string, number> = Object.create(null);
  const edges: Record<string, number> = Object.create(null);
  let plain = 0;
  for (const n of model.nodes) {
    // Every kind is listed, palette or not: a kind without a colour is still a kind the data distinguishes.
    // Hiding it made a 46-kind graph look like a one-kind graph.
    if (n.kind) nodes[n.kind] = (nodes[n.kind] ?? 0) + 1;
    else plain++;
  }
  for (const e of model.edges) if (e.kind && Object.hasOwn(profile.edgePalette, e.kind)) edges[e.kind] = (edges[e.kind] ?? 0) + 1;
  return { nodes, edges, plain };
}

/** Size multiplier: three levels, multiplied with the size the data gives. */
const SCALES = [0.5, 1, 2] as const;
/** How long to rest before the panel pops (no flashing all along when sweeping a row), and how long before it closes after leaving (moving from entry to panel crosses a gap). */
const OPEN_DELAY_MS = 120;
const CLOSE_GRACE_MS = 200;
const LEGEND_PLACE = { side: 'top', align: 'start' } as const;
const CHANGE_ORDER: ChangeKind[] = ['added', 'changed', 'moved', 'merged', 'removed'];

/** Interaction within a panel is managed by Legend as a whole; each entry only reports events with its own key. */
interface LegendCtl {
  enter: (key: string, e: React.PointerEvent) => void; leave: (key: string, e: React.PointerEvent) => void;
  tap: (key: string) => void; focus: (key: string, on: boolean, visible: boolean) => void;
  /** The action that changes the result (toggling, picking a color): close the panel, clear the highlight, show the real look. */
  done: (key: string, byKeyboard: boolean) => void;
  picking: (on: boolean) => void;
}

function Item(p: {
  k: string; open: boolean; ctl: LegendCtl; title: string; mark: ReactNode; label?: ReactNode; count?: number;
  color: string; onPick: (c: string) => void;
  off?: boolean; onToggle?: () => void;
  scale?: number; onScale?: (k: number) => void; glyph?: 'dot' | 'line';
}) {
  const t = useStrings();
  const { k, open, ctl } = p;
  const item = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const well = useRef<HTMLInputElement>(null);
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);
  const placement = usePanelPlacement(open, item, panel, LEGEND_PLACE);
  // The panel must escape the scrollable legend body or it is clipped by the 40% cap.
  // Portal it into the canvas root so the theme variables still apply.
  useLayoutEffect(() => {
    setPortalRoot((item.current?.closest('.gb-root') as HTMLElement | null) ?? document.body);
  }, []);
  // Native color picker: `input` previews live all the way (React's onChange), `change` is the final pick (picker closed).
  useEffect(() => {
    const el = well.current;
    if (!el) return;
    const commit = () => ctl.done(k, false);
    el.addEventListener('change', commit);
    return () => el.removeEventListener('change', commit);
  }, [ctl, k, open]);
  const finish = (byKeyboard: boolean) => { ctl.done(k, byKeyboard); if (byKeyboard) btn.current?.focus({ preventScroll: true }); };
  return (
    <span ref={item} className={`gb-lg-item${p.off ? ' off' : ''}${open ? ' is-open' : ''}`}
      onPointerEnter={(e) => ctl.enter(k, e)} onPointerLeave={(e) => ctl.leave(k, e)}
      onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); finish(true); } }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)
          && !(e.relatedTarget as Element | null)?.closest?.('.gb-lg-pop')) ctl.focus(k, false, false);
      }}>
      <button
        ref={btn} type="button" className="gb-lg-hit" aria-expanded={open} aria-haspopup="dialog" title={p.title}
        aria-label={p.label ? undefined : p.title}
        onClick={() => ctl.tap(k)}
        onFocus={(e) => ctl.focus(k, true, e.currentTarget.matches(':focus-visible'))}
      >
        {p.mark}{p.label && <span>{p.label}</span>}{p.count != null && <b>{p.count}</b>}
      </button>
      {open && portalRoot && createPortal((
        <div
          ref={panel} className="gb-lg-pop gb-glass gb-raised gb-round" role="dialog" aria-label={p.title} data-side={placement?.side}
          style={placement
            ? { position: 'absolute', left: placement.left, top: placement.top, right: 'auto', bottom: 'auto' }
            : { position: 'absolute', visibility: 'hidden' }}
          onPointerEnter={(e) => ctl.enter(k, e)} onPointerLeave={(e) => ctl.leave(k, e)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(true); } }}
        >
          {p.onToggle && (
            <button type="button" className={`gb-lg-eye${p.off ? ' off' : ''}`} aria-pressed={!p.off}
              aria-label={p.off ? t.legendShow : t.legendHide} title={p.off ? t.legendShow : t.legendHideTip}
              onClick={(e) => { p.onToggle!(); finish(e.detail === 0); }}>
              <Eye off={p.off} />
            </button>
          )}
          <label className="gb-lg-well" title={`${t.legendColor} · ${p.color}`}>
            <i style={{ background: p.color }} />
            <input ref={well} type="color" value={p.color} aria-label={t.legendColor} onClick={() => ctl.picking(true)}
              onChange={(e) => p.onPick(e.target.value)} />
          </label>
          {p.onScale && <i className="gb-lg-sep" />}
          {p.onScale && (
            <span className="gb-lg-segm" role="group" aria-label={t.legendSize}>
              {SCALES.map((s) => (
                <button key={s} type="button" className={s === (p.scale ?? 1) ? 'on' : ''} aria-pressed={s === (p.scale ?? 1)}
                  title={`${s}×`} onClick={() => p.onScale!(s)}>
                  <svg viewBox="0 0 16 10" width={16} height={10}>
                    {p.glyph === 'line'
                      ? <line x1={2} y1={5} x2={14} y2={5} stroke="currentColor" strokeWidth={s * 1.6} strokeLinecap="round" />
                      : <circle cx={8} cy={5} r={1.6 + s * 1.4} fill="currentColor" />}
                  </svg>
                </button>
              ))}
            </span>
          )}
        </div>
      ), portalRoot)}
    </span>
  );
}

function Eye({ off }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.4}
      strokeLinecap="round" strokeLinejoin="round">
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx={8} cy={8} r={2} />
      {off && <path d="M2.5 2.5l11 11" />}
    </svg>
  );
}

function NodeMark({ color, shape = 'circle', ring, off, scale = 1 }: {
  color: string; shape?: Shape; ring: string; off?: boolean; scale?: number;
}) {
  // Turned off: hollow, only a ring of its own color. The size multiplier shows a little (the mark's cell is only so big).
  const paint = off ? { fill: 'none', stroke: color, strokeWidth: 1.4 } : { fill: color, stroke: ring, strokeWidth: 1.2 };
  const r = (off ? 4.8 : 5.5) * (1 + 0.2 * Math.log2(scale));
  return (
    <svg className="gb-lg-mark" viewBox="0 0 14 14" width={14} height={14}>
      {shape === 'hexagon'
        ? <polygon points={[0, 1, 2, 3, 4, 5].map((i) => `${7 + r * Math.sin(i * Math.PI / 3)},${7 - r * Math.cos(i * Math.PI / 3)}`).join(' ')} {...paint} />
        : shape === 'diamond' ? <polygon points={`7,${7 - r} ${7 + r},7 7,${7 + r} ${7 - r},7`} {...paint} />
          : shape === 'rect' ? <rect x={7 - r * 0.85} y={7 - r * 0.85} width={r * 1.7} height={r * 1.7} rx={1.5} {...paint} />
            : <circle cx={7} cy={7} r={r} {...paint} />}
    </svg>
  );
}

/** Containment edges: a wedge from thin to thick, light to dark: the skeleton ramp on the graph itself. */
function SkeletonEdge({ theme }: { theme: GraphTheme }) {
  const id = useMemo(() => `gb-lg-contain-${Math.random().toString(36).slice(2)}`, []);
  return (
    <svg className="gb-lg-mark" viewBox="0 0 30 12" width={30} height={12}>
      <defs>
        <linearGradient id={id}>
          <stop offset="0" stopColor={skeletonColor(theme, 0)} />
          <stop offset="1" stopColor={skeletonColor(theme, 1)} />
        </linearGradient>
      </defs>
      <polygon points="1,5.25 29,3 29,9 1,6.75" fill={`url(#${id})`} />
    </svg>
  );
}

export interface LegendProps {
  flow?: boolean;
  /** The host's model (counts follow it). */
  model: GraphModel;
  /** The effective profile (look applied) and the one **without the look**: "Reset" resets to the latter. */
  profile: GraphProfile;
  theme: GraphTheme;
  look: GraphLook;
  onLook: (l: GraphLook) => void;
  /** The main instance: marks are read from it. */
  cy: unknown;
  hidden: { nodes: string[]; edges: string[] };
  onToggle: (which: 'nodes' | 'edges', kind: string) => void;
  /** "Reset" also brings hidden kinds back: the legend does three things (color, hide, size), and reset resets all three. */
  onShowAll: () => void;
  onEmphasis: (em: { nodeKinds?: string[]; edgeKinds?: string[] } | null) => void;
  delta: GraphDelta | null;
  /** The host's caption (`note`), on the legend's top row: which dataset this is, how big. */
  caption?: ReactNode;
  /** Collapsed: only a button remains. */
  collapsed: boolean;
  onCollapsed: (v: boolean) => void;
}

/** Animate measured sizes: the legend can wrap to any number of rows. Keep text at its natural width while the shell moves. */
function LegendFrame({ collapsed, children }: { collapsed: boolean; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const size = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    const el = root.current!;
    const before = size.current;
    const after = el.getBoundingClientRect();
    size.current = after;
    if (!before || (before.width === after.width && before.height === after.height)
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const body = el.firstElementChild as HTMLElement;
    body.style.width = `${body.getBoundingClientRect().width}px`;
    const timing = { duration: 220, easing: getComputedStyle(el).getPropertyValue('--gb-ease').trim() };
    const motion = el.animate([
      { width: `${before.width}px`, height: `${before.height}px`, overflow: 'clip' },
      { width: `${after.width}px`, height: `${after.height}px`, overflow: 'clip' },
    ], timing);
    const fade = body.animate([{ opacity: 0 }, { opacity: 1 }], timing);
    motion.onfinish = () => { body.style.width = ''; size.current = el.getBoundingClientRect(); };
    return () => {
      // Reversing midway starts from the visible size, rather than the previous destination.
      if (motion.playState === 'running') size.current = el.getBoundingClientRect();
      motion.cancel(); fade.cancel(); body.style.width = '';
    };
  }, [collapsed]);
  useLayoutEffect(() => {
    const el = root.current!;
    const ro = new ResizeObserver(() => {
      if (!el.getAnimations().length) size.current = el.getBoundingClientRect();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div className="gb-legend gb-glass gb-raised gb-round" ref={root}>{children}</div>;
}

export default function Legend(p: LegendProps) {
  const t = useStrings();
  const { look, onLook, theme, profile } = p;
  const count = useMemo(() => tally(p.model, profile), [p.model, profile]);

  /* ── One "focus": from entering an entry until the result changes or the mouse leaves ─────────────────
   * Keys are `n:kind` / `e:kind`; the two structure entries are `n:` / `e:`.
   *   open    which entry's panel is open (it is the spotlighted class)
   *   focused which entry has keyboard focus (spotlight only, no panel)
   *   picking the native color picker is open: leaving does not close the panel (the picker is outside the window), no dimming either
   *   quiet   the entry whose result just changed: even with the mouse still on it, no popping and no spotlight until it leaves */
  const [open, setOpen] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const quiet = useRef<string | null>(null);
  const pointer = useRef<string>('mouse');
  const over = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const openRef = useRef(open); openRef.current = open;
  const pickingRef = useRef(picking); pickingRef.current = picking;
  const close = useCallback(() => { clearTimeout(timer.current); setOpen(null); setPicking(false); }, []);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      pointer.current = e.pointerType;
      if (openRef.current
        && !rootRef.current?.querySelector('.gb-lg-item.is-open')?.contains(e.target as Node)
        && !(e.target as Element | null)?.closest?.('.gb-lg-pop')) close();
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [close]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const ctl = useMemo<LegendCtl>(() => ({
    enter: (key, e) => {
      if (e.pointerType !== 'mouse') return;
      over.current = key;
      clearTimeout(timer.current);
      if (quiet.current === key || openRef.current === key) return;
      // One entry is already open: switch directly, like a menu bar.
      if (openRef.current && !pickingRef.current) { setOpen(key); return; }
      if (!openRef.current) timer.current = setTimeout(() => setOpen(key), OPEN_DELAY_MS);
    },
    leave: (key, e) => {
      if (e.pointerType !== 'mouse') return;
      if (over.current === key) over.current = null;
      if (quiet.current === key) quiet.current = null;
      clearTimeout(timer.current);
      if (openRef.current === key && !pickingRef.current) timer.current = setTimeout(close, CLOSE_GRACE_MS);
    },
    tap: (key) => {
      clearTimeout(timer.current);
      quiet.current = null;
      // Touch screens have no hover: tap to open, tap again to close. With a mouse it is usually already open from hover, and clicking does not close it.
      if (openRef.current === key) { if (pointer.current === 'touch') close(); return; }
      setPicking(false);
      setOpen(key);
    },
    focus: (key, on, visible) => {
      if (on) { if (visible && quiet.current !== key) setFocused(key); return; }
      setFocused((f) => (f === key ? null : f));
      if (quiet.current === key && over.current !== key) quiet.current = null;
      if (openRef.current === key && !pickingRef.current) close();
    },
    done: (key, byKeyboard) => { quiet.current = byKeyboard || over.current === key ? key : null; close(); },
    picking: (on) => setPicking(on),
  }), [close]);
  const slot = (key: string) => ({ k: key, open: open === key, ctl });
  const nodeKinds = Object.keys(count.nodes).sort((a, b) => count.nodes[b] - count.nodes[a] || a.localeCompare(b));
  const edgeKinds = Object.keys(profile.edgePalette).filter((k) => count.edges[k]);
  const shapes = useMemo(() => new Map<string, Shape>(), [p.cy, profile.style]);
  const shape = (k: string) => {
    const cy = p.cy as any;
    if (!shapes.has(k) && cy && !cy.destroyed()) {
      const node = cy.nodes(`.${cls(k)}`)[0];
      if (node) shapes.set(k, shapeOf(node.pstyle('shape').value));
    }
    return shapes.get(k);
  };

  const spot = picking || p.collapsed ? null : open ?? focused;
  const onEmphasis = p.onEmphasis;
  useEffect(() => {
    const kind = spot?.slice(2);
    onEmphasis(!kind ? null : spot!.startsWith('n:') ? { nodeKinds: [kind] } : { edgeKinds: [kind] });
  }, [spot, onEmphasis]);
  useEffect(() => () => onEmphasis(null), [onEmphasis]);

  const set = <K extends keyof GraphLook>(key: K, kind: string, v: unknown) =>
    onLook({ ...look, [key]: { ...(look[key] as Record<string, unknown> | undefined), [kind]: v } });
  const setSkeleton = (c: string) => onLook({ ...look, skeleton: c });
  const name = (k: string) => profile.kindLabels[k] ?? k;
  /** Kinds without a palette entry are drawn as skeleton; the legend still shows them, with that colour. */
  const colorOfKind = (k: string) => profile.nodePalette[k] ?? theme.skeleton;
  /* The swatch and the color picker both show **the color on the graph under this theme**; what is stored is the light version. */
  const shown = (c: string) => themeColor(theme, c);

  const content = p.collapsed ? (
    <button type="button" className="gb-lg-toggle" aria-expanded={false} aria-label={t.legend} title={t.legend}
      onClick={() => p.onCollapsed(false)}>
      <Icon d={I.legend} />
    </button>
  ) : (
    <div className="gb-lg" ref={rootRef}>
      <ScrollArea className="gb-lg-body">
      {p.caption && <div className="gb-lg-cap">{p.caption}</div>}
      <div className="gb-lg-row">
        {count.plain > 0 && (
          <Item {...slot('n:')} color={theme.skeleton} onPick={setSkeleton} title={t.legendPlain}
            mark={<NodeMark color={defaultNodeColor(theme, 0.3)} ring={theme.canvas} />} label={t.legendPlainName} count={count.plain} />
        )}
        {nodeKinds.map((k) => {
          const off = p.hidden.nodes.includes(k);
          const scale = profile.nodeSize[k] ?? 1;
          return (
            <Item key={k} {...slot(`n:${k}`)} color={shown(colorOfKind(k))}
              title={profile.nodePalette[k] ? name(k) : `${name(k)} — ${t.noColor}`} off={off}
              onToggle={() => p.onToggle('nodes', k)}
              onPick={(c) => set('nodePalette', k, untheme(theme, c))}
              scale={scale} glyph="dot" onScale={(s) => set('nodeSize', k, s)}
              mark={<NodeMark color={shown(colorOfKind(k))} shape={shape(k)} ring={theme.canvas} off={off} scale={scale} />}
              label={name(k)} count={count.nodes[k]} />
          );
        })}
      </div>
      <div className="gb-lg-row">
        <Item {...slot('e:')} color={theme.skeleton} onPick={setSkeleton} title={p.flow ? t.flowKey ?? t.legendContains : t.legendContains}
          mark={<SkeletonEdge theme={theme} />} label={p.flow ? t.flowOrder ?? 'Reading order' : t.legendContainsName} />
        {edgeKinds.map((k) => {
          const off = p.hidden.edges.includes(k);
          const scale = profile.edgeWidth[k] ?? 1;
          return (
            <Item key={k} {...slot(`e:${k}`)} color={shown(profile.edgePalette[k])} title={name(k)} off={off}
              onToggle={() => p.onToggle('edges', k)}
              onPick={(c) => set('edgePalette', k, untheme(theme, c))}
              scale={scale} glyph="line" onScale={(s) => set('edgeWidth', k, s)}
              mark={<EdgeMark kind={k} off={off} />}
              label={name(k)} count={count.edges[k]} />
          );
        })}
      </div>
      {p.delta && (
        /* Change legend: only a legend, not a filter. Marks match the text on the graph: strikethrough = removed, underline = added. */
        <div className="gb-lg-row gb-lg-diff">
          {CHANGE_ORDER.filter((k) => p.delta!.counts[k] > 0).map((k) => (
            <span key={k} className={`gb-lg-chg${PAST_KINDS.has(k) ? ' past' : ''}`}>
              <i style={{ boxShadow: `0 0 0 2px ${DIFF_COLORS[k]}b0, 0 0 0 5px ${DIFF_COLORS[k]}40` }} />
              {/* Same marks as the text on the graph: strikethrough = removed, underline = added. */}
              <span style={k === 'added' ? { textDecoration: `underline 2px ${DIFF_COLORS[k]}`, textUnderlineOffset: 3 }
                : PAST_KINDS.has(k) ? { textDecoration: `line-through 2px ${DIFF_COLORS[k]}` } : undefined}>{t.change[k]}</span>
              <b>{p.delta!.counts[k]}</b>
            </span>
          ))}
        </div>
      )}
      <div className="gb-lg-foot">
        {isEmptyLook(look) && !p.hidden.nodes.length && !p.hidden.edges.length
          ? <span>{t.legendHint}</span>
          : <button type="button" onClick={() => { onLook({}); p.onShowAll(); }}>{t.legendReset}</button>}
      </div>
      </ScrollArea>
      <span className="gb-lg-act">
        <button type="button" className="gb-lg-btn" onClick={() => p.onCollapsed(true)} aria-expanded aria-label={t.legend} title={t.legend}>
          <Icon d={I.collapse} size={13} />
        </button>
      </span>
    </div>
  );
  return <LegendFrame collapsed={p.collapsed}>{content}</LegendFrame>;
}
