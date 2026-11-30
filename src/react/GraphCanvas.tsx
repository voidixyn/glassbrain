'use client';
/**
 * glassbrain · GraphCanvas — the one graph canvas component
 *
 * Scopes project immutable versions before they enter the same canvas pipeline.
 *
 *   node subtree / source files    → local layout, pass animation and comparison
 *   which layer / stack as 2.5D    → interpolate from the flat layout to the fitted floors
 *   search                         → visibility unchanged; dims the rest and flies there
 *
 * Coordinates are computed outside the canvas by glassbrain/layout and poured in (preset). Two wins:
 * ① 2.5D layering is projected before pouring, no other renderer needed; ② layout can run
 * in a worker, so the page does not freeze while a large graph is laid out.
 *
 * All domain knowledge comes from the profile; this component knows no business concept at all.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { indexModel, type GraphModel } from '../model';
import { defaultProfile, validateModelBySource, type GraphChecks, type GraphIssue, type GraphProfile } from '../profile';
import { buildElements, VIRTUAL_ROOT, type BuiltElements, type CyElement } from '../elements';
import { FULL_VIEW, isFiltering, planeView, resolveView, searchNodes, type GraphView } from '../view';
import { chromeStyle, DIFF_INK, GK_CSS, graphStyle, LABEL_MAX_EM, LIGHT_THEME, mixHex, nodeWeight, plateColors, type GraphTheme } from '../style';
import { edgeKindHidden, installPainter, type Painter } from '../paint';
import { computeLayout, type Plate, type Positions } from '../layout/engine';
import { flowTree, flowElements, include, includeFlowAt, type Bounds } from '../layout/flow';
import { placeFlow, installFlowFrames } from './flow-frames';
import { preparePlanes } from '../layout/planes';
import { inlinePool } from '../layout/inline-pool';
import type { LayoutRunnerPool } from '../layout/run-job';
import { anchorOf, diffSkinStyle, edgeFade, edgeTraffic, FADE_BASE, FADE_NAMES, planSkins,
  planTransition, resolveSpec, sampleSkinStyle, sampleTransition, SKIN_SIZE_PROPS, type EndState, type FadeName,
  type SkinChange, type StyleMap, type StyleTween, type AnimateSpec, type TransitionReport } from '../animate';
import { diffModels, edgeKey, stepUnion, unionSides, STEP_FLAG, type ChangeKind, type DiffOptions, type GraphDelta } from '../diff';
import { solveDiffLayout, type DiffLayoutSpec, type DiffSolve } from '../layout/diff-layout';
import { relaxNodes, relaxOverlaps } from '../layout/relax';
import { idPhase, labelBox, planLabels, type LabelInput, type LabelSide } from '../layout/readability';
import type { GraphNode } from '../model';
import { projectLayers } from '../subgraph';
import { useSubgraph } from './useSubgraph';
import Toolbar, { ZoomDock, type ControlId, type SearchResult } from './Toolbar';
import { installSelectionHalo } from './selection';
import { ZoomBoundary } from './ZoomBoundary';
import { installGraphInput, type PreviewTarget } from './input';
import { easeInOut, frameTranslation, inspectionViewport, lerpRect, readViewport, toRect, toView, zoomPath, type Viewport } from './camera';
import { Drawer } from './Drawer';
import { ObjectDetails, inspect, type SelectedNode } from './DetailPanel';
import type { InspectTarget } from './Inspector';
import EditPanel, { type EditTarget, type RenderEditor } from './EditPanel';
import { EdgeMarks, edgeMarksFor } from './EdgeMark';
import Legend, { applyLook, type GraphLook } from './Legend';
import { StringsContext } from './i18n';
import { type EditError, checkEdit, sameEdge, type EditOp } from '../edit';
import { EN, type GraphStrings } from '../strings';
import DiffOverlay, { edgePath, type DiffGeometry, type NodeBox } from './DiffOverlay';


/** How long raising / flattening layers, or switching between single layers, takes. It is an action (not data changing), so it is shorter than a data switch. */
const PLANE_MS = 720;
/** Travel distance sets the flight duration within these bounds. */
const FLY_MS_PER_S = 380;
const FLY_MS = { min: 280, max: 1100 };
/** At most this many entries in the search dropdown. */
const SEARCH_LIST = 8;
/** Framing padding (screen px) and the maximum zoom when framing. */
const FIT_PAD = 56;
const FIT_MAX_ZOOM = 1.5;
/** The scene extends behind the side drawer; camera targets use the exposed part of each pane. */
function cameraWidth(cy: any): number {
  const el: HTMLElement = cy.container();
  const stage = el.closest('.gb-stage')!;
  return Math.max(0, Math.min(el.clientWidth, stage.getBoundingClientRect().right - el.getBoundingClientRect().left));
}
const planeKey = (v: GraphView | null) => v ? JSON.stringify([!!v.planes, v.layers ?? null]) : '';
/** The view axes that decide what is visible. Only a change here reframes: typing a search should not make the camera jump. */
/** Layer plates with each layer's current brightness: unselected layers have no plate, and a plate fades with its layer. */
const litPlates = (plates: Plate[], alphaOf: (layer: string) => number): Plate[] =>
  plates.map((p) => ({ ...p, alpha: alphaOf(p.layer) })).filter((p) => p.alpha > 0.001);
const shownIn = (v: GraphView) => (layer: string) => (!v.layers || v.layers.includes(layer) ? 1 : 0);


/* ── Label channel ──────────────────────────────────────────────────────
 * The verdict (who shows, on which side) comes from layout/readability.ts: share + focus distance → score → greedy
 * placement (no label over a label, no label over a named node). This is its **presentation**: a ledger (how bright and
 * how big each node's label is right now), a fade loop that only runs while something changes, a canvas layer for the
 * text, plus three rules:
 *   · **Text is always above nodes.** cytoscape draws element by element, "node then label", so a later node always
 *     covers an earlier label and no stylesheet order can fix it. So text is not drawn by cytoscape: its labels stay only
 *     for measuring sizes, and on-screen text is drawn on a canvas stacked above it, redrawn whenever cytoscape redraws.
 *   · **Frame 0 is the previous frame.** The ledger survives instance rebuilds and is drawn the moment a new instance
 *     mounts, the same contract as the transition's "presence" and "look" channels.
 *   · **No re-verdict while a transition plays.** For the whole switch (layout wait + tween) visibility is frozen and
 *     labels follow their nodes; after the curtain one re-verdict fades in. Coordinates change every frame, and judging
 *     every frame only makes labels flicker.
 * **Main instance only.** Diff mode (including the left mirror) is untouched: cytoscape still draws labels there. */
/** Label font size (screen px, constant under zoom), picked in this narrow range by how much hangs off the node.
 *  It reads the same number as the node size (`nodeWeight`): how much weight a node carries, node and label say the same. */
const LABEL_FONT = { min: 12, max: 15 };
const labelFontOf = (leaves: number) => LABEL_FONT.min + (LABEL_FONT.max - LABEL_FONT.min) * nodeWeight(leaves);
const labelCss = (px: number, bold = false) => `${bold ? 600 : 400} ${px}px ui-sans-serif, system-ui, sans-serif`;
/** Default minimum gap between labels (screen px); the `labelSpacing` prop overrides it. */
const LABEL_SPACING = 6;
const MAX_ANIMATED_NODES = 3000;
/** The label halo: width (screen px, half outside the glyph) and how strongly the node color tints it: faint enough not
 *  to compete with the text, strong enough to match it to its node at a glance. */
const LABEL_HALO = 4;
const LABEL_TINT = 0.25;
/** Hover: how long to wait after leaving before clearing (no flicker when sweeping between nodes). The fade itself is in paint.ts. */
const HOVER_OUT_MS = 120;
/** Hover: coming from "nothing hovered", rest this long before it counts (no fog when the mouse just crosses the graph).
 *  Moving between targets while already hovering does not wait: that is someone looking. 90 ms is below the
 *  "feels instant" threshold and longer than it takes to sweep across a node. */
const HOVER_IN_MS = 90;
/** Default strength of semantic edges. */
const SEMANTIC_OPACITY = 0.8;
/** Opacity of all text (with its halo): text is an annotation layer on top of the graph and should not bury nodes and edges. */
const LABEL_ALPHA = 0.7;
/** How long one show / hide takes. The verdict is binary; the presentation slides through this time. */
const LABEL_FADE_MS = 280;
/** Incumbent hysteresis: a label already shown gets this many extra points when ranking. Greedy ranking is unstable under
 *  tiny perturbations; without this, panning one pixel can swap the whole set and labels flicker. */
const LABEL_HOLD = 0.1;
/** Extra points for labels one hop from the hovered node: ahead of all others, and those that do not fit still yield.
 *  Structure + focus distance add up to at most 2, placement and breathing keep it under 2.2, so 3 is enough; more makes no difference. */
const HOVER_BOOST = 3;
/** Extra points for labels of nodes that changed in a diff (added, removed, edited, moved): same idea, ahead of unchanged ones. */
const CHANGE_BOOST = 3;
/** Whether to re-verdict every frame while the viewport moves depends on how long the last one took: cheap (small graph)
 *  follows the hand every frame; expensive (thousands of nodes) only lets labels ride along and judges once after the
 *  motion stops for this long. Otherwise every frame lays out text and dragging drops frames. */
const LABEL_REPLAN_BUDGET_MS = 8;
const LABEL_SETTLE_MS = 140;
/** How long without interaction counts as idle, and how long each breath lasts once idle before another batch shows. */
const BREATH_IDLE_MS = 4000;
const BREATH_INTERVAL_MS = 2600;
/** Amplitude of the breathing phase drift. Two labels in opposite phase differ by 2× amplitude, just past the hysteresis,
 *  so each beat only the few whose phase sits at the extremes swap. Hysteresis and breathing are two sides of one inequality. */
const BREATH_AMPLITUDE = 0.08;
const smoothstep = (x: number) => x * x * (3 - 2 * x);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Label sprites. The font size is a screen constant, so a label (with its halo) is rasterized once and blitted every frame
 * after. Stroking a few hundred labels twice per frame is the most expensive thing in this layer (stroked text skips the glyph cache).
 * The halo: no solid backing box (that would punch a background into the graph), just a stroke along the glyphs: first in the
 * canvas color so text reads even over an edge, then a thin tint of the node's own color on the same stroke so you can tell which node it belongs to.
 * The key includes color and theme, so a reskin or theme switch is a different sprite. Kept LRU; the oldest goes when full.
 */
type Sprite = HTMLCanvasElement & { cssW: number; cssH: number };
const SPRITE_MAX = 1500;
const sprites = new Map<string, Sprite>();
/** The halo tint is quantized to 32 levels: it only tints at 25%, so a small difference is invisible; during a reskin tween
 *  node colors change every frame, and without quantizing every label would need a new sprite every frame. */
const tintOf = ([r, g, b]: number[]) => `rgb(${[r, g, b].map((v) => Math.round(v / 8) * 8).join(',')})`;
let spriteRuler: CanvasRenderingContext2D | null = null;
/** Change marks on text in a diff, following the old track-changes convention: removed (left only) is struck through, added
 *  is underlined. The line takes that change's color (same as the legend and halos). Edited and moved are not marked:
 *  the halo already says it and more marks would be noise. Canvas text has no text-decoration, so the line is drawn into the sprite once. */
type LabelMark = 'strike' | 'underline';
const markOf = (kind: ChangeKind | undefined): LabelMark | null =>
  kind === 'removed' || kind === 'merged' ? 'strike' : kind === 'added' ? 'underline' : null;
/** The line's ink: the change color moved 30% toward the text color. Green and dark red still read on light and dark, hue unchanged. */
const lineInk = (mark: LabelMark, th: GraphTheme) =>
  mixHex(mark === 'strike' ? DIFF_INK.removed : DIFF_INK.added, th.nodeText, 0.3);

function labelSprite(text: string, px: number, bold: boolean, tint: string, th: GraphTheme, dpr: number,
  mark: LabelMark | null = null): Sprite {
  const key = `${dpr}|${px}|${bold ? 1 : 0}|${tint}|${th.canvas}|${th.nodeText}|${mark ?? ''}|${text}`;
  let sp = sprites.get(key);
  if (sp) { sprites.delete(key); sprites.set(key, sp); return sp; }
  if (sprites.size >= SPRITE_MAX) sprites.delete(sprites.keys().next().value!);
  const font = labelCss(px, bold);
  spriteRuler ??= document.createElement('canvas').getContext('2d');
  let w = text.length * px * 0.56;
  if (spriteRuler) { spriteRuler.font = font; w = spriteRuler.measureText(text).width; }
  const cssW = Math.ceil(w + LABEL_HALO * 2 + 4), cssH = Math.ceil(px * 1.5 + LABEL_HALO);
  sp = Object.assign(document.createElement('canvas'), { cssW, cssH }) as Sprite;
  sp.width = Math.ceil(cssW * dpr); sp.height = Math.ceil(cssH * dpr);
  const c = sp.getContext('2d');
  if (c) {
    c.scale(dpr, dpr);
    c.font = font; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
    c.lineWidth = LABEL_HALO;
    c.strokeStyle = th.canvas; c.strokeText(text, cssW / 2, cssH / 2);
    c.globalAlpha = LABEL_TINT; c.strokeStyle = tint; c.strokeText(text, cssW / 2, cssH / 2);
    c.globalAlpha = 1; c.fillStyle = th.nodeText; c.fillText(text, cssW / 2, cssH / 2);
    if (mark) {
      const y = cssH / 2 + (mark === 'strike' ? 0.5 : px * 0.62);
      c.strokeStyle = lineInk(mark, th); c.lineWidth = Math.max(1.5, px / 9); c.lineCap = 'round';
      c.beginPath(); c.moveTo((cssW - w) / 2, y); c.lineTo((cssW + w) / 2, y); c.stroke();
    }
  }
  sprites.set(key, sp);
  return sp;
}

/** What a label looks like right now: o = on-screen opacity (mid-fade), t = verdict (0/1), f = font size, w = text width (screen px),
 *  side = which side of the node, next = the side to move to (fade out in place first, then light up there). */
interface LabelState { o: number; t: number; f: number; w: number; side: LabelSide; next?: LabelSide }

/** In a profile only the palette is pure "look": recoloring never changes geometry, so only
 *  the stylesheet is swapped, no rebuild, no relayout. Any other field (parsing, layering, class rules, the style escape
 *  hatch…) changing means a different graph. Returns the profile "without look": when nothing but the palette changed, it is the previous one, same reference. */
/**
 * Hide semantic edges by kind (for the paths without a painter): those kinds, and edges with a hidden endpoint. **Only touches
 * what changed:** what was hidden last time and should not be now comes back (writing `element` explicitly, not relying on
 * fallback; see the mirror comment), newly hidden ones go, and nothing else is touched, so display values written by other channels (transition, exit) survive. Returns what it hid.
 */
function hideEdgesByKind(cy: any, hn: Set<string>, he: Set<string>, prev: Set<string>): Set<string> {
  const off = new Set<string>();
  if (hn.size || he.size) {
    cy.edges().forEach((e: any) => {
      if (edgeKindHidden(e.hasClass('contains'), e.data('kind'), he) || hn.has(e.source().data('kind')) || hn.has(e.target().data('kind'))) off.add(e.id());
    });
  }
  for (const id of prev) if (!off.has(id)) cy.$id(id).style('display', 'element');
  for (const id of off) cy.$id(id).style('display', 'none');
  return off;
}

const LOOK_ONLY = new Set(['nodePalette', 'edgePalette', 'nodeSize', 'edgeWidth']);
function useShapeOf(p: GraphProfile): GraphProfile {
  const ref = useRef(p);
  const prev = ref.current as unknown as Record<string, unknown>;
  const next = p as unknown as Record<string, unknown>;
  if (prev !== next) {
    for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
      if (!LOOK_ONLY.has(k) && prev[k] !== next[k]) { ref.current = p; break; }
    }
  }
  return ref.current;
}

/** Where a layout came from (as `onLayout` reports it):
 *  `preset` the host's `layout` covered everything · `cache` nothing was computed, an existing result was reused (local cache, or the one already on screen) ·
 *  `fresh` a full recompute ·
 *  `continue` continued (full recompute starting from existing coordinates) · `relayout` the user pressed "Relayout" in the canvas menu. */
export interface LayoutInfo { source: 'preset' | 'cache' | 'fresh' | 'continue' | 'relayout'; ms: number }

/** Two coordinate sets with the same content (same ids, same x/y). `layout` is often a new object every render (the host
 *  reads the file again, or stores what `onLayout` reported). Comparing by reference would relayout every time: with
 *  unchanged coordinates the transition ends at once, `onLayout` reports again, the host stores again, forever. So compare by content. */
function samePositions(a: Positions | null | undefined, b: Positions | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const p = a[k], q = b[k];
    if (!q || p.x !== q.x || p.y !== q.y) return false;
  }
  return true;
}

/** Layout elements that need coordinates: every node except the synthetic virtual root (containment is drawn as edges, a parent is a point with coordinates too). */
function placedIdsOf(elements: CyElement[]): string[] {
  const out: string[] = [];
  for (const el of elements) {
    const id = el.data.id as string;
    if (!el.data.source && id !== VIRTUAL_ROOT) out.push(id);
  }
  return out;
}

export interface GraphCanvasProps {
  model: GraphModel;
  /** Default = the generic profile (reads {nodes,edges}, one layer, neutral colors). */
  profile?: GraphProfile;
  /** Versions with this key share node identities across profile changes. By default the structural profile identifies the dataset. */
  datasetKey?: string;
  /** Controlled view. If omitted the component owns it (defaultView is the initial value). */
  view?: GraphView;
  onViewChange?: (v: GraphView) => void;
  defaultView?: Partial<GraphView>;
  /** Scales all node sizes, multiplied with the `share` curve. Default 1. Pure look: swaps the stylesheet, no rebuild,
   *  no relayout (layout ignores it). Browse mode only: in diff mode both columns are always 1 so they line up. */
  nodeScale?: number;
  /** Strength of semantic edges (everything but containment), 0–1, default 0.8. In browse mode they are hairlines that do
   *  not thicken with zoom (1px by default; `profile.edgeWidth` can multiply it). This is the value at "normal density per
   *  screen": the more edges on screen the fainter each, the fewer the more solid (see SEM_INK in paint.ts). Pure look: no stylesheet swap, no relayout, one redraw. */
  semanticOpacity?: number;
  /** Temporarily spotlight some classes (say the mouse is over the host's legend): those light up, the rest dim, the same
   *  mechanism as search hits; hidden classes are brought out too. Edge classes bring their endpoints. null = clear, back to search hits. Browse mode only. */
  emphasis?: { nodeKinds?: string[]; edgeKinds?: string[] } | null;
  /** Minimum gap between labels (screen px), default 6. Smaller is denser and shows more labels; larger is sparser.
   *  "No label over a label" and "no label over a named node" are unaffected. Readability field (browse mode) only. */
  labelSpacing?: number;
  /** Layout execution path. **Main thread by default**: it runs anywhere (including offline file:// pages,
   *  where browsers disable Worker outright). Hosts with their own bundler pass workerPool for parallel cores:
   *    import { workerPool } from 'glassbrain/layout/worker-pool';
   *  The library does not guess the host's bundler, so the default is the one that always works. */
  pool?: LayoutRunnerPool;
  /** Graph colors and matching controls. Pure look: swapping the theme never rebuilds or relays out the graph. */
  theme?: GraphTheme;
  className?: string;
  style?: CSSProperties;
  /** Built-in controls default to visible. Pass false for a canvas with only its caption. */
  controls?: false | Partial<Record<ControlId, boolean>>;
  /** Rich text renderer injection (the host's markdown component). */
  renderText?: (text: string) => ReactNode;
  onSelect?: (node: SelectedNode | null) => void;
  /** Receives the cytoscape instance (for debugging / custom interaction). Called again when the instance is rebuilt. */
  onReady?: (cy: any) => void;
  /** Flat host diagnostics, shown as graph lint when checks is omitted. */
  issues?: GraphIssue[];
  /** Complete results supplied by the host, independent of view filtering. */
  checks?: GraphChecks;
  /** Verbatim CLI lint report for the displayed graph. */
  issueReport?: string;
  /** Host actions for findings in the full graph. */
  issueActions?: ReactNode;
  /** Validation results go out; set controls.issues to false when the host shows them itself. */
  onIssues?: (issues: GraphIssue[]) => void;
  /**
   * Whether data changes animate. **On by default**, nothing to pass: the component remembers the previous frame's
   * coordinates and walks from there when new data arrives. Pass false to turn it off, or an object for duration / easing / size cap.
   *
   * Only holds for nodes with **the same id**. Where ids change (dedupe merges) you need `idMapping`, otherwise
   * old ones can only fade out and new ones fade in, with no visible "merging".
   */
  animate?: boolean | AnimateSpec;
  /**
   * **Matching rule**: decides which things in the old and new versions are the same. By default ids are compared verbatim.
   * Required when the two versions live in different namespaces (source-prefixed before a merge, renumbered after),
   * otherwise you get "everything added, everything removed". The `key` passed to `diffModels` is the same thing: matching
   * has one implementation shared by animation and diff, so "animation says same, diff says one add one remove" cannot happen.
   */
  matchKey?: (node: GraphNode) => string;
  /**
   * **Preset layout**: this version's `{ nodeId: {x, y} }`, usually what you stored from `onLayout`. With several versions of
   * data, the host stores one per version and passes the current one. One id table cannot cover all versions: continue is a
   * full recompute, surviving nodes shift a little each version, and drawing version one with the last version's coordinates makes shared nodes look welded in place.
   *
   * Each time a layout is needed, sources are tried in this order, stopping at the first hit:
   *   ① the preset covers **every** node of this version → used as is, nothing solved.
   *   ② the local cache (localStorage, addressed by structure) has this structure → use it. Survives reloads; `clearLayoutCache()` clears it.
   *   ③ solve now, per `layoutMode`.
   * The preset is never rewritten: when the user presses "Relayout", the new result goes to the local cache and to `onLayout`; storing it is up to you.
   */
  layout?: Positions | null;
  /**
   * How ③ solves:
   *   `'fresh'` (default)  **full recompute** from sampled sectors: ordered siblings follow their numbers; others shuffle sectors.
   *   `'continue'`         **continue**: also a full recompute, but starting from existing coordinates (this frame on screen, gaps filled from the preset)
   *                        instead of rebuilding sectors. Missing coordinates are filled from the sector seed.
   * Only decides the first time: the result goes into the cache (each mode separately), so the same structure hits the cache next time and never drifts.
   * Re-layout always bypasses saved coordinates and rebuilds sectors, regardless of this mode.
   */
  layoutMode?: 'fresh' | 'continue';
  /** Called once per layout produced (including "Relayout" in the canvas menu): flat coordinates, and where they came from.
   *  To persist, store them and pass them back as `layout` next time. Not called in diff mode. */
  onLayout?: (positions: Positions, info: LayoutInfo) => void;
  /** Called once after each transition with its account. When you cannot see the animation, this is the only thing to check against. */
  onTransition?: (report: TransitionReport & { layoutMs: number; animated: boolean }) => void;
  /**
   * **A transition is an uninterruptible scene.** New data arriving midway does not cut in; it is **queued**:
   * the next scene plays after this one, and only the latest data is kept (the versions in between were never drawn,
   * skipping them loses nothing; exactly the semantics a throttle should have).
   *
   * This callback is that gate's switch; hosts use it to grey out "switch data" controls: **without feedback, a
   * click that does nothing is worse than a blocked one.**
   *
   * The window matches the scene exactly: from accepting a switch (layout starts) to the curtain, **including the
   * layout wait**: the screen holds the previous frame then, and that belongs to this switch.
   */
  onBusy?: (busy: boolean) => void;
  /**
   * Diff result (what `diffModels()` returns). Passing it enters diff mode: primitive colors give way to change
   * marks, and changed nodes get a breathing halo. **model must still be delta.model** (the union graph).
   */
  diff?: GraphDelta | null;
  /** Available files across passes, including those absent in the active pass. */
  sourceFiles?: string[];
  /** Compare raw versions after applying the current scope. An alternative to a precomputed diff. */
  compareWith?: { model: GraphModel; options?: DiffOptions };
  /** Only mark changes on these ids; pair with `changedSubset()` for "changes only". */
  diffOnly?: Set<string> | null;
  /**
   * **Two columns is the diff; there is no other arrangement.** Left = before, right = now, sharing one set of coordinates and one viewport:
   * any node present in both versions is the same screen pixel in both columns (measured max coordinate difference: 0), so a glance
   * matches them up. The left instance is a **dumb mirror**: no layout, no view algebra, no transitions.
   *
   * There used to be a single-column arrangement that overlaid both versions on one graph; it is gone, along with its ghosting
   * vocabulary. One logic beats two, and in a single column "only in old" and "only in new" fight for space, which is exactly
   * the hardest part of a diff to read.
   */
  /**
   * Fusion: one shared frozen skeleton + taking turns pushing each side's own parts apart. See layout/diff-layout.ts.
   * Default `{ rounds: 1 }`, i.e. "the new version does not move at all, the old one adapts": that is the only path that keeps
   * "press compare and no surviving node moves".
   */
  diffLayout?: DiffLayoutSpec;
  /** Called once when the fusion solve finishes (which steps ran, how long). When you cannot see the layout, this is the only thing to check against. */
  onDiffLayout?: (r: { steps: { side: 'before' | 'after'; iterations: number }[]; layoutMs: number }) => void;
  /** Bottom-left caption (title / stats). */
  note?: ReactNode | ((model: GraphModel, diff: GraphDelta | null) => ReactNode);
  emptyMessage?: ReactNode;
  /** UI strings. The library ships English only; other languages come from the host (partial is fine). `examples/strings-zh.ts` is a ready Chinese sample. */
  strings?: Partial<GraphStrings>;
  /**
   * **Pass it and the graph is editable**: "More ⋯" gets add node / add edge, and the detail panel gets "Edit".
   * The library never changes the model or touches files: each edit is just an `EditOp` handed out; the host applies it
   * with `applyEdit` to its own model and passes it back, and the transition shows the change. Not editable in compare mode. See edit.ts.
   */
  onEdit?: (op: EditOp) => void;
  /** Full editable graph when the drawn model omits a layer anchor. */
  editModel?: GraphModel;
  validateEdit?: (op: EditOp) => EditError | null;
  /** Replace the free-form part of the edit panel (label / kind / data, JSON) with the host's own editor. */
  renderEditor?: RenderEditor;
  /** "Re-structure" in ⋯: the host re-hangs and renumbers the graph (see cli/restructure.ts) and hands back a new model.
   *  Without it the item is absent. Pure callback: the library never edits. */
  onRestructure?: () => void;
  /** Optional inline content under Re-structure in the existing toolbar popup. */
  restructureContent?: ReactNode;
  /**
   * How markdown in details (rendered by default) resolves relative URLs: images, links. Return null = cannot resolve
   * (link keeps only its text, image is not drawn). E.g. data extracted from a repository's docs resolves to that repository's raw file URLs.
   */
  resolveUrl?: (url: string, node: GraphNode) => string | null;
  /**
   * Look overrides: colors / sizes / skeleton color the viewer changed in the legend, layered over profile and theme. Controlled or
   * self-owned, like `view`; to remember it (across sessions, per dataset) take `onLookChange` and store it. See `GraphLook`.
   */
  look?: GraphLook;
  defaultLook?: GraphLook;
  onLookChange?: (look: GraphLook) => void;
}

let cssInjected = false;
function injectCss() {
  if (cssInjected || typeof document === 'undefined') return;
  cssInjected = true;
  const el = document.createElement('style');
  el.id = 'glassbrain-css';
  el.textContent = GK_CSS;
  document.head.appendChild(el);
}

/** A group of elements with "the same skin and the same difference", plus the style tween they run this time. */
interface SkinGroup {
  eles: any;
  tween: StyleTween[];
  /** The ones with no in-between (`dashed`→`solid`): the old value goes on at the start and comes off at the end. */
  steps: StyleMap;
  /** Every property this group overrides, space separated (the format cytoscape's removeStyle accepts). */
  props: string;
  stepProps: string;
}

/**
 * Reskin list → groups of style tweens. **Read in two passes, because reading full styles is not cheap**: one element's full
 * computed style has over five hundred properties, ~0.1 ms per read, and reading 167 elements twice is tens of milliseconds.
 *
 *   ① pick one representative per "old skin → new skin" pair and read it fully twice to find **which properties actually differ**;
 *   ② read only those properties for every element in the group, and merge into one group only where values are identical.
 *
 * Step ② cannot be skipped: profile colors may well come from `mapData`, so two nodes with the same pair of skins
 * can have different colors, and without this step the whole group would be painted the representative's color.
 *
 * "What the old skin looks like" is read by **briefly putting the old classes back on, asking, and restoring synchronously**: no
 * frame boundary is crossed, so this in-between state never appears on screen. Restoring uses the element's **original class list**,
 * not a rebuilt one: the union and the new model can disagree by one on "is this a container" (its only child left), and a rebuilt
 * list would lose `container`.
 */
function planSkinTweens(cy: any, skins: SkinChange[]): SkinGroup[] {
  if (!skins.length) return [];
  const byPair = new Map<string, any[]>();
  const pastOf = new Map<string, string>();
  for (const sk of skins) {
    const el = cy.$id(sk.id);
    if (el.empty()) continue;
    pastOf.set(sk.id, sk.past);
    const k = `${sk.past}\n${sk.now}`;
    const arr = byPair.get(k);
    arr ? arr.push(el) : byPair.set(k, [el]);
  }
  const out: SkinGroup[] = [];
  for (const els of byPair.values()) {
    const orig: string[][] = els.map((el: any) => el.classes());
    const wearPast = () => cy.batch(() => els.forEach((el: any, i: number) => {
      // gb-* are the diff channel; reskinning leaves them alone (gb-node is part of the skin, the exception).
      const flags = orig[i].filter((c) => c.startsWith('gb-') && c !== 'gb-node');
      el.classes([...pastOf.get(el.id())!.split(' '), ...flags]);
    }));
    const restore = () => cy.batch(() => els.forEach((el: any, i: number) => el.classes(orig[i])));

    const nowFull: StyleMap = els[0].style();
    wearPast();
    const pastFull: StyleMap = els[0].style();
    const probe = diffSkinStyle(pastFull, nowFull);
    const cand = [...probe.tween.map((t) => t.prop), ...Object.keys(probe.steps)];
    if (!cand.length) { restore(); continue; }

    const read = (el: any): StyleMap => {
      const m: StyleMap = {};
      for (const prop of cand) m[prop] = el.style(prop);
      return m;
    };
    const past = els.map(read);          // still wearing the old skin
    restore();
    const now = els.map(read);

    const sub = new Map<string, number[]>();
    els.forEach((_: any, i: number) => {
      const k = JSON.stringify([past[i], now[i]]);
      const arr = sub.get(k);
      arr ? arr.push(i) : sub.set(k, [i]);
    });
    for (const idxs of sub.values()) {
      const { tween, steps } = diffSkinStyle(past[idxs[0]], now[idxs[0]]);
      const props = [...tween.map((t) => t.prop), ...Object.keys(steps)];
      if (!props.length) continue;
      out.push({
        eles: cy.collection(idxs.map((i) => els[i])),
        tween, steps,
        props: props.join(' '),
        stepProps: Object.keys(steps).join(' '),
      });
    }
  }
  return out;
}

/**
 * Which **set** of marks this transition should read.
 *
 * In browse mode the union comes from `diffModels`, marked `gb-added` / `gb-removed` / `gb-merged`;
 * in diff mode it comes from `stepUnion`, marked `gb-step-*`. Both must be read right, because in diff mode
 * `gb-removed` means **"this is a change"** (a ghost meant to be seen), not "this leaves now".
 * Read the wrong set and a whole field of ghosts fades out the moment the scene starts.
 */
interface Marks { gone: string[]; arrived: string }
const DIFF_MARKS: Marks = { gone: ['gb-removed', 'gb-merged'], arrived: 'gb-added' };
const STEP_MARKS: Marks = { gone: [STEP_FLAG.removed], arrived: STEP_FLAG.added };
/** Does this switch change anything on stage: a node in or out or changed, or an edge in or out. */
const stirs = (d: GraphDelta) => {
  if (d.changes.length) return true;
  const e = edgeTraffic(d);
  return e.in + e.out > 0;
};
const goneSel = (m: Marks) => m.gone.map((c) => '.' + c).join(', ');

/**
 * **Who enters and who leaves** on screen: one source only, the marks on the elements.
 *
 * The data change (delta) is only part of it: synthetic things in the element table (the virtual root) are not in the data but
 * still enter and leave. The "presence" channel and the curtain used to read marks while transition planning, framing and
 * pre-layout coordinate filling read the delta, so one node was fading out while being planned as "staying" and framed in
 * (after a version switch the picture leaned to one side, leaving a gap meant for it). Now every "who enters, who leaves" question asks here.
 */
function presenceOf(inst: any, marks: Marks): Map<string, 'gone' | 'new'> {
  const out = new Map<string, 'gone' | 'new'>();
  if (!inst || inst.destroyed()) return out;
  inst.nodes(goneSel(marks)).forEach((n: any) => out.set(n.id(), 'gone'));
  inst.nodes('.' + marks.arrived).forEach((n: any) => { if (!out.has(n.id())) out.set(n.id(), 'new'); });
  return out;
}
/** Elements leaving (nodes and edges): exactly the batch tucked away after the scene. */
const goneIn = (inst: any, marks: Marks): Set<string> => {
  const out = new Set<string>();
  if (inst && !inst.destroyed()) inst.elements(goneSel(marks)).forEach((el: any) => out.add(el.id()));
  return out;
};

/**
 * The four groups of the "presence" channel. **Only the situation at both ends and the marks matter, not a single coordinate**, so the
 * moment the union mounts the groups can be formed and their base points written, without waiting for layout.
 *
 * Which group is decided by one pure function, `edgeFade` (see animate.ts: one axiom + "an edge has no position of
 * its own"). This only does the rough work: read classes to see the situation, collect each group.
 *
 * **No more special case for containment edges.** Synthetic containment edges used to never carry marks, so they had to be
 * guessed from connectivity; now a reparent makes `buildElements` honestly emit two (the old with gb-removed, the new with
 * gb-added), exactly like every other edge.
 */
function presenceGroups(cy: any, live: boolean, marks: Marks): Record<FadeName, any> {
  /* **No additions or removals this time means no "presence" to play.** The gb-* marks on the union are left over from the
   * **previous** switch (renderModel stays that union until the next switch); grouping by them would fade the previous batch
   * of new elements in again. That is exactly where the full-screen flash on "Recompute" came from. */
  const bucket: Record<FadeName, any[]> = { cut: [], out: [], in: [], graft: [] };
  if (live) {
    const stateOf = (n: any): EndState => (marks.gone.some((c) => n.hasClass(c))
      ? 'gone' : n.hasClass(marks.arrived) ? 'new' : 'stay');
    cy.nodes().forEach((n: any) => {
      const s = stateOf(n);
      if (s === 'gone') bucket.out.push(n);
      else if (s === 'new') bucket.in.push(n);
    });
    cy.edges().forEach((e: any) => {
      const flag = e.hasClass(marks.arrived) ? 'added' as const
        : marks.gone.some((c) => e.hasClass(c)) ? 'removed' as const : null;
      const k = edgeFade(stateOf(e.source()), stateOf(e.target()), flag);
      if (k) bucket[k].push(e);
    });
  }
  return {
    cut: cy.collection(bucket.cut), out: cy.collection(bucket.out),
    in: cy.collection(bucket.in), graft: cy.collection(bucket.graft),
  };
}

/**
 * The union may contain nodes **that neither single-version solve gave coordinates to**. The only real source is the **synthetic
 * virtual root**: each version has a single top level, together they have >1, so the root exists only in the union. In connected
 * mode it is a real node; without coordinates it sits at (0,0), showing up as a fan of long lines dragged off the graph.
 *
 * It sits down nearby: at its children's centroid, or the overall centroid without children. Same idea as where entering
 * nodes land: **a thing without a position takes the position of its relatives**.
 */
function seatOrphans(pos: Positions, built: BuiltElements, excluded: ReadonlySet<string> = new Set()): void {
  const missing: string[] = [];
  let sx = 0, sy = 0, n = 0;
  for (const el of built.elements) {
    if (el.data.source) continue;
    const id = el.data.id as string;
    if (excluded.has(id)) continue;
    const p = pos[id];
    if (p) { sx += p.x; sy += p.y; n++; } else missing.push(id);
  }
  if (!missing.length || !n) return;
  const mid = { x: sx / n, y: sy / n };
  for (const id of missing) {
    let cx = 0, cy = 0, k = 0;
    for (const [child, parent] of built.parentOf) {
      if (parent !== id) continue;
      const p = pos[child];
      if (p) { cx += p.x; cy += p.y; k++; }
    }
    pos[id] = k ? { x: cx / k, y: cy / k } : mid;
  }
}

/**
 * **Lay the previous frame's coordinates back onto a freshly built instance.**
 *
 * Any change to the element set means a new instance, and in a new instance every node is piled at (0,0). Until the layout
 * finishes the picture would be empty: a flash on every data update, nobody sees "what the previous version looked like", and there is nothing to animate from.
 *
 * Elements the previous version did not have (new this time) **land where they grow from**: the first ancestor up the parent chain
 * that was on screen in the previous frame. That is the same function as the "sprout" leg's base point (`anchorOf`), so "mount
 * frame = sample 0" holds coordinate for coordinate, not approximately. Only when the whole parent chain is new (a whole new
 * tree) does it fall back to the centroid; that branch only fades in, it does not move.
 *
 * **Both instances go through this.** It used to be the main instance only, while the mirror laid out `baseRef` via `syncMirror`,
 * and `baseRef` is the **previous round's** target coordinates. Once matching renamed things (the old side's ids swapped with `resolved`)
 * nothing matched, so the whole left column piled at the origin with edges pulled from the graph to (0,0): the **dangling lines and glows**,
 * and the "left column did not move along", all came from that.
 */
function seatFromLastFrame(cy: any, prev: Positions, parentOf: (id: string) => string | undefined): void {
  const vals = Object.values(prev);
  if (!vals.length) return;
  const mid = {
    x: vals.reduce((s, p) => s + p.x, 0) / vals.length,
    y: vals.reduce((s, p) => s + p.y, 0) / vals.length,
  };
  const seat = (id: string) => {
    const anc = anchorOf(id, (q) => !!prev[q], parentOf);
    return anc ? prev[anc] : mid;
  };
  cy.batch(() => {
    cy.nodes(':childless').forEach((n: any) => n.position(prev[n.id()] ?? seat(n.id())));
  });
}

/**
 * **The right column should show only "now".** The main instance holds the union, so each time its display is rewritten
 * the past half must be hidden again; same path as view filtering (only toggle display), no rebuild, no relayout.
 *
 * **Hide as soon as the union mounts; do not wait for `applyView`.** `applyView` runs after the curtain, so for the whole
 * second of the tween the right column also drew the past version: two versions overlaid, glows smeared together. That is
 * where the "muddle" came from, and it appeared exactly in the second someone is staring at.
 */
function hideGhosts(cy: any): void {
  cy.elements('.gb-removed, .gb-merged').style('display', 'none');
}

/** Empty geometry = the overlay draws nothing. Used mid-tween to take the marks down (see playTransition). */
const EMPTY_GEOM: DiffGeometry = { nodes: {}, edges: [] };

/**
 * Geometry snapshot after landing, for the overlay to hug the primitives. **Measured per column**: the two columns have different
 * visible sets, so compound sizes and edge control points differ too.
 *
 * `hidden` is the half of this column **tucked away after the scene** (`leftRef` / `leftPastRef`). It must be excluded:
 * after a switch the instance still holds the **union** (the previous version's elements are only `display:none`, not removed),
 * and measuring them would make the overlay draw a glow around **an edge that cannot be drawn**: the **dangling smears**.
 * The rule in one line: **the overlay hugs what is drawn, not what is present.**
 */
function measureDiffGeom(cy: any, hidden: ReadonlySet<string>): DiffGeometry {
  const nodes: Record<string, NodeBox> = {};
  cy.nodes().forEach((n: any) => {
    if (hidden.has(n.id())) return;
    const p = n.position();
    nodes[n.id()] = { x: p.x, y: p.y, w: n.outerWidth(), h: n.outerHeight() };
  });
  /* Measure both added and removed edges: single column and right column use the added, left uses the removed; the overlay picks.
   * These are **model coordinates** (sourceEndpoint/controlPoints/targetEndpoint all are),
   * so one outer `<g transform>` takes care of pan and zoom. */
  const edges: DiffGeometry['edges'] = [];
  cy.edges('.gb-added, .gb-removed').forEach((e: any) => {
    if (e.hasClass('gb-flow-parent') || hidden.has(e.id()) || !nodes[e.source().id()] || !nodes[e.target().id()]) return;
    try {
      const d = edgePath(e.sourceEndpoint(), e.controlPoints() ?? [], e.targetEndpoint());
      if (d.includes('NaN')) return;                       // same: measured before landing, drop it
      edges.push({
        id: e.id(),
        kind: e.hasClass('gb-added') ? 'added' : 'removed',
        source: e.source().id(), target: e.target().id(), d,
      });
    } catch { /* degenerate cases like coincident endpoints make cytoscape throw; just skip this one */ }
  });
  return { nodes, edges };
}

function inspectionElement(cy: any, item: InspectTarget) {
  if ('node' in item) return cy.$id(item.node);
  const { edge } = item;
  return cy.$id(edge.source).connectedEdges().filter((e: any) => !e.hasClass('contains') && sameEdge(e.data(), edge));
}

function hasTarget(model: GraphModel, target: InspectTarget) {
  return 'node' in target ? model.index.has(target.node) : model.edges.some(e => sameEdge(e, target.edge));
}

/** The viewport to restore when leaving this visit for its predecessor (or closing the first visit). */
type InspectionVisit = { item: InspectTarget; returnView?: Viewport };

type ScopeCamera = { id: string; dx: number; dy: number; zoom: number };
type ScopeUI = {
  active: boolean; subtree?: string | null; origins?: string[] | null; label: string;
  files: string[]; change: (subtree: string | null, origins?: string[]) => void;
  before?: GraphModel; after: GraphModel; local: GraphModel; missing: string;
  leaveFor: (target: InspectTarget) => void;
};

export default function GraphCanvas(props: GraphCanvasProps) {
  const profileWorld = useShapeOf(props.profile ?? defaultProfile);
  const [innerView, setInnerView] = useState<GraphView>({ ...FULL_VIEW, ...props.defaultView });
  const [innerLook, setInnerLook] = useState<GraphLook>(props.defaultLook ?? {});
  const look = props.look ?? innerLook;
  const setLook = useCallback((next: GraphLook) => {
    if (!props.look) setInnerLook(next);
    props.onLookChange?.(next);
  }, [props.look, props.onLookChange]);
  const rawView = props.view ?? innerView;
  const patchView = useCallback((patch: Partial<GraphView>) => {
    const next = { ...(props.view ?? innerView), ...patch };
    if (!props.view) setInnerView(next);
    props.onViewChange?.(next);
  }, [props.view, props.onViewChange, innerView]);

  const scopeKey = JSON.stringify(rawView.subtree ? ['node', rawView.subtree] : rawView.origins?.length ? ['files', ...rawView.origins] : []);
  const scoped = useSubgraph(props, rawView);
  const cy = useRef<any>(null);
  const destination = useRef<InspectTarget | null>(null);
  const returnCamera = useRef<ScopeCamera | null>(null);
  const fullLayers = useRef<Pick<GraphView, 'layers' | 'planes'>>({ layers: null, planes: undefined });
  const change = (subtree: string | null, origins?: string[], target?: InspectTarget) => {
    destination.current = target ?? null;
    if (!scoped.active) {
      fullLayers.current = { layers: rawView.layers, planes: rawView.planes };
      returnCamera.current = null;
      const graph = cy.current;
      if (graph && !graph.destroyed()) {
        const center = { x: cameraWidth(graph) / 2, y: graph.height() / 2 };
        let nearest = Infinity;
        graph.nodes(':visible').forEach((n: any) => {
          if (n.id() === VIRTUAL_ROOT) return;
          const pos = n.renderedPosition(), dx = pos.x - center.x, dy = pos.y - center.y;
          const distance = dx * dx + dy * dy;
          if (distance < nearest) {
            nearest = distance;
            returnCamera.current = { id: n.id(), dx, dy, zoom: graph.zoom() };
          }
        });
      }
    }
    const layers = subtree || origins?.length || target ? { layers: null, planes: false } : fullLayers.current;
    patchView({ subtree, origins: origins ?? null, query: '', ...layers });
  };
  const strings = props.strings;
  const lastRoot = useRef<{ id: string; label: string } | null>(null);
  const root = rawView.subtree && (scoped.after.index.get(rawView.subtree) ?? scoped.before?.index.get(rawView.subtree));
  if (root) lastRoot.current = root;
  const label = rawView.subtree
    ? (lastRoot.current?.id === rawView.subtree ? lastRoot.current.label : rawView.subtree)
    : (rawView.origins ?? []).join(', ');
  const scope: ScopeUI = { active: scoped.active, subtree: rawView.subtree, origins: rawView.subtree ? null : rawView.origins, label,
    files: scoped.origins, change, before: scoped.before, after: scoped.after, local: scoped.current,
    leaveFor: target => change(null, undefined, target),
    missing: rawView.subtree ? strings?.absentNode ?? EN.absentNode : strings?.absentSource ?? EN.absentSource };
  const localView = useMemo(() => ({ ...rawView, subtree: null, origins: null }), [rawView]);
  const caption = typeof props.note === 'function' ? props.note(scoped.current, scoped.delta)
    : props.note ?? (scoped.active ? (strings?.stats ?? EN.stats)(scoped.current.nodes.length, scoped.current.edges.length) : undefined);
  return <CanvasScene {...props} look={look} onLookChange={setLook} scopeKey={scopeKey} scope={scope} sourceDiff={props.diff} world={props.datasetKey ?? profileWorld}
    restoreCamera={returnCamera} destination={destination} note={caption} view={localView} setView={patchView}
    model={scoped.model} diff={scoped.delta} profile={scoped.profile} editModel={scoped.after}
    onReady={instance => { cy.current = instance; props.onReady?.(instance); }}
    layout={scoped.active ? null : props.layout} onLayout={scoped.active ? undefined : props.onLayout}
  />;
}

type SceneProps = Omit<GraphCanvasProps, 'note'> & {
  scopeKey: string; scope: ScopeUI; sourceDiff?: GraphDelta | null; world: GraphProfile | string; view: GraphView; setView: (patch: Partial<GraphView>) => void;
  restoreCamera: { current: ScopeCamera | null }; destination: { current: InspectTarget | null }; note?: ReactNode;
};
function CanvasScene(props: SceneProps) {
  const {
    scope, view: rawView, setView, model, profile: baseProfile = defaultProfile, theme: baseTheme = LIGHT_THEME, pool,
    className, style, controls = {}, renderText, onSelect, onIssues,
    note, emptyMessage, onReady, onEdit, renderEditor, resolveUrl, onRestructure, restructureContent,
    animate = true, matchKey, onTransition, onBusy, layout: presetLayout = null, layoutMode = 'fresh', onLayout, diff = null, diffOnly = null,
    diffLayout, onDiffLayout, nodeScale = 1, labelSpacing = LABEL_SPACING,
    semanticOpacity = SEMANTIC_OPACITY, emphasis: hostEmphasis = null,
  } = props;
  const bare = controls === false;
  const detailPanel = controls && controls.detailPanel !== false;
  const legend = controls && controls.legend !== false;
  const look = props.look!;
  const setLook = props.onLookChange!;
  const lookProfile = useMemo(() => applyLook(baseProfile, look), [baseProfile, look]);
  const theme = useMemo(() => (look.skeleton ? { ...baseTheme, skeleton: look.skeleton } : baseTheme), [baseTheme, look.skeleton]);
  const rootStyle = useMemo(() => ({ ...chromeStyle(theme), ...style }), [theme, style]);
  /** The class pointed at in the legend overrides the host's emphasis. */
  const [legendEmphasis, setLegendEmphasis] = useState<{ nodeKinds?: string[]; edgeKinds?: string[] } | null>(null);
  const emphasis = legendEmphasis ?? hostEmphasis;
  /** On a narrow canvas (phone, small embed) the legend starts collapsed: judged by the canvas's own width, not the window. */
  const [legendCollapsed, setLegendCollapsed] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if ((stageRef.current?.clientWidth ?? 1000) < 640) setLegendCollapsed(true);
  }, []);
  /** The main instance (the legend reads marks from it). Replaced on rebuild. */
  const [liveCy, setLiveCy] = useState<unknown>(null);
  /** `profile` below is always the one without look (see useShapeOf): it stays put when only the palette changes, so the instance is not rebuilt.
   *  The stylesheet is always assembled fresh from the latest `lookProfile`. */
  const requestedProfile = useShapeOf(lookProfile);
  // Accept the projected floors with their model, including when a switch waits for the current scene.
  const [profile, setProfile] = useState(requestedProfile);
  // `error` is a nested group: a language pack that gives only a few entries must still fall back to English for the rest.
  const strings = useMemo(() => ({ ...EN, ...props.strings, error: { ...EN.error, ...props.strings?.error } }), [props.strings]);

  const containerRef = useRef<HTMLDivElement>(null);
  /** This canvas, as the owner of its layout runs (see computeLayout): another canvas on the page never supersedes them. */
  const [layoutOwner] = useState(() => ({}));
  const cyRef = useRef<any>(null);
  /** The left column **mirror**. A dumb instance: no layout, no view algebra, no transitions. It does three
   *  things: lay down the same coordinates, hide what exists only in the new version, follow the main instance's
   *  viewport. All the "smarts" stay in the main instance, so the two columns cannot disagree. */
  const mirrorRef = useRef<any>(null);
  const edgeMarks = useMemo(() => edgeMarksFor(lookProfile, theme, liveCy, () => mirrorRef.current), [lookProfile, theme, liveCy]);
  const mirrorElRef = useRef<HTMLDivElement>(null);
  /** Loop guard for two-way viewport sync. */
  const syncingRef = useRef(false);
  const baseRef = useRef<Positions>({});
  const runRef = useRef(0);
  const platesRef = useRef<Plate[]>([]);
  /** Coordinates **on screen right now**. Differs from baseRef (this round's layout target) mid-tween:
   *  this holds the half-interpolated values. It is the start of the next transition and the seed of the next layout.
   *  It lives in a ref because it must **survive instance rebuilds**: when the element set changes cytoscape is new,
   *  and the previous version's coordinates exist only here. */
  const dispRef = useRef<Positions>({});
  const visibleFrameRef = useRef(new Set<string>());
  const framingRef = useRef('');
  /** The model actually rendered. Normally = the `model` prop; during a data switch = **the union of old and new**.
   *  This is the pivot of the whole animation: during the transition both versions are present, so each position has only
   *  one end point (from the union layout), and "how to align two versions" never arises.
   *
   *  In diff mode it is **the host's union** (with a switch union on top). The right column draws only "now" but holds
   *  both versions: sizes are measured, framing is computed and the camera is solved for both columns together, and all
   *  three need "every element present". **Present is present; drawn or not is display's business.** */
  const [renderModel, setRenderModel] = useState<GraphModel>(model);
  /** The model from the previous prop: the "before" side of the next switch. */
  const prevModelRef = useRef<GraphModel | null>(null);
  /** Coordinate history belongs to a single dataset across its versions. */
  const prevWorldRef = useRef<SceneProps['world'] | null>(null);
  /** The model the left column actually renders. Normally = the old side; during a switch = **the union of both versions' old sides**. */
  const [pastRenderModel, setPastRenderModel] = useState<GraphModel | null>(null);
  /* **The data drawn and the profile must belong to the same world.** On a dataset switch the host gives a new profile
   * and a new model in the same render, but `renderModel` only changes in the effect below. In the beat between, the element
   * table is "old data + new profile": a short-lived instance gets built, layout takes the new data's coordinates while layer
   * membership looks up the old data's table, misses, and everything lands on layer 0, flattened and recorded as "previous
   * frame"; next beat the right instance is built and the transition flies from those flat coordinates up to the stacked
   * ones (the whole graph floats up from the bottom, the overview crosses the whole picture). So when the profile changes,
   * the drawn data is swapped in this very render: one instance, one landing, start to finish. */
  const world = props.world;
  const [renderWorld, setRenderWorld] = useState(world);
  if (renderWorld !== world) {
    setRenderWorld(world);
    setProfile(requestedProfile);
    setRenderModel(model);
    setPastRenderModel(null);
  }
  /** What this switch will play. It starts only once layout is done (before that the end point is unknown). */
  const pendingRef = useRef<GraphDelta | null>(null);
  /** Which set of marks this transition reads (browse = the diffModels set, diff = the stepUnion set). */
  const marksRef = useRef<Marks>(DIFF_MARKS);
  /** The left column's previous model, and the union it plays this time. **The mirror needs both versions present too**: if
   *  only the main instance had a union, the left column could only jump to the new past version, while what the user watches is "both sides change together". */
  const prevPastRef = useRef<GraphModel | null>(null);
  const pendingPastRef = useRef<GraphDelta | null>(null);
  /** The half the left column tucks away after the scene. */
  const leftPastRef = useRef<Set<string>>(new Set());
  /** The half tucked away after the scene (the past). **Toggles display, no rebuild, no relayout**: reuses the library's
   *  rule that "the view only decides what is visible"; removing elements is not a new mechanism. */
  const leftRef = useRef<Set<string>>(new Set());
  /** Nodes that changed skin in this switch (decided when the delta is computed, because the previous model is still at hand then). */
  const pendingSkinsRef = useRef<SkinChange[]>([]);
  /** **Frame 0 of this transition is already on the canvas.**
   *
   *  The base points of the "presence" and "look" channels need no coordinates (entering from 0, leaving from 1, reskins
   *  put the old values on first), so they can be written the moment the union mounts, without waiting for layout. Between
   *  them sit an await, a React render and a few paints, and those frames used to belong to nobody: `gb-added` is just an
   *  ordinary class in browse mode, so new nodes and edges **were drawn in full with default styles**. The audience saw
   *  "the new stuff is already here" and only then the cut and the sprout, which made both meaningless. Reskins were worse:
   *  they jumped to the new skin first and were covered back with the old one when the transition started, **playing backwards once**.
   *
   *  `disarm` undoes these inline styles: the curtain, landing directly and re-arming all go through it. */
  const armedRef = useRef<{
    groups: Record<FadeName, any>;
    skins: SkinGroup[];
    changes: SkinChange[];
    disarm: () => void;
  } | null>(null);
  const tweenRef = useRef<{ raf: number; safety: ReturnType<typeof setTimeout> } | null>(null);
  const layoutMsRef = useRef(0);
  /** The previous instance's viewport. Reused across rebuilds; otherwise the camera resets to zoom=1, which is exactly
   *  where the "whole graph unfolds from scratch" feeling came from. */
  const prevViewportRef = useRef<{ zoom: number; pan: { x: number; y: number } } | null>(null);
  /** Measured leaf sizes (layout needs them). Note they are measured **before layout**, without compound expansion,
   *  so diff halos do not use them; they use haloBoxes measured from cytoscape after landing. */
  const dimsRef = useRef<Record<string, { w: number; h: number }>>({});
  /** The label channel's ledger. In a ref for the same reason as dispRef: it must **survive instance rebuilds**, so the
   *  new instance's frame 0 is written from it and the text on screen matches the previous frame. */
  const labelsRef = useRef(new Map<string, LabelState>());
  /** Frame id of the fade loop. Runs only while some label is changing and stops itself when all have arrived. */
  const labelRafRef = useRef<number | null>(null);
  /** Hover: the delayed clear timer after leaving. */
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The main instance's painter (see paint.ts). Lives and dies with the instance. */
  const painterRef = useRef<Painter | null>(null);
  /** The text layer (stacked above cytoscape), plus the pen and cache used to measure text width (size|text → width). */
  const labelCanvasRef = useRef<HTMLCanvasElement>(null);
  /** The set for the diff left column (mirror): ledger and canvas. Each column lays out its own text; same code, picked per instance. */
  const mirrorLabelsRef = useRef(new Map<string, LabelState>());
  const mirrorCanvasRef = useRef<HTMLCanvasElement>(null);
  const laneOf = (cy: any) => (cy && cy === mirrorRef.current
    ? { book: mirrorLabelsRef, canvas: mirrorCanvasRef }
    : { book: labelsRef, canvas: labelCanvasRef });
  const measureRef = useRef<{ ctx: CanvasRenderingContext2D | null; cache: Map<string, number> } | null>(null);
  /** The rAF coalescing gate for re-verdicts (one storm of viewport events computes once), the idle breathing timer and phase,
   *  and the timestamp of "someone last touched it": breathing only runs while nobody does. */
  const readabilityRafRef = useRef<number | null>(null);
  /** How long the last re-verdict took, and the catch-up timer after the viewport stops (see LABEL_REPLAN_BUDGET_MS). */
  const replanCostRef = useRef(0);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const breathTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const breathPhaseRef = useRef(0);
  const lastInteractionRef = useRef(0);

  /** **Flat** coordinates from layout (not yet raised to 2.5D), and which layer each node is on. Raising and flattening
   *  layers project from this (`projectAt`), so switching does not recompute. */
  const rawRef = useRef<Positions>({});
  const rawFlowRef = useRef(false);
  const layerOfRef = useRef<Map<string, string>>(new Map());
  /** How far the layer transition has progressed (0 = flat, 1 = 2.5D), how bright each layer is, which view is already on screen
   *  (`planeKey`), and the frame id of that tween. */
  const planeTRef = useRef(0);
  const layerAlphaRef = useRef(new Map<string, number>());
  const projectedViewRef = useRef<GraphView | null>(null);
  const planeTweenRef = useRef<number | null>(null);
  /** Frame id of the search fly-to. */
  const flyRef = useRef<number | null>(null);
  /** At its curtain `requestLayout` continues with a layer switch, but `playPlanes` is defined after it: go through a ref. */
  const playPlanesRef = useRef<((cy: any) => void) | null>(null);
  const sightRef = useRef('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [trail, setTrail] = useState<InspectionVisit[]>([]);
  const trailRef = useRef(trail); trailRef.current = trail;
  const target = trail.at(-1)?.item;
  const forgetInspectionViews = useCallback(() => {
    setTrail(path => path.some(visit => visit.returnView) ? path.map(({ item }) => ({ item })) : path);
  }, []);
  /** The edit panel is open (it takes the detail panel's place). */
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [inspectedScope, setInspectedScope] = useState(props.scopeKey);
  if (inspectedScope !== props.scopeKey) {
    setInspectedScope(props.scopeKey);
    setTrail([]);
    setEditing(null);
  }
  const editingModel = props.editModel ?? model;
  const editable = !bare && !!onEdit && !diff;
  const onEditRef = useRef(onEdit); onEditRef.current = onEdit;
  /** A just-created node: once its entrance has played, select it and fly to it. */
  const pendingPickRef = useRef<string | null>(null);
  /** This data change was caused by an edit: keep the selection across the instance rebuild. */
  const keepSelRef = useRef<InspectTarget | undefined>(undefined);
  const pickRef = useRef<(id: string) => void>(() => {});
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null);
  const plateInk = useMemo(() => {
    const colors = new Map<string, ReturnType<typeof plateColors>>();
    return (hue: string) => {
      const cached = colors.get(hue);
      if (cached) return cached;
      const ink = plateColors(theme, hue);
      colors.set(hue, ink);
      return ink;
    };
  }, [theme]);
  const [plates, setPlates] = useState<Plate[]>([]);
  /** The layer whose name is hovered in 2.5D: its nodes are spotlighted (see respot) and its plate deepens. */
  const [hotLayer, setHotLayer] = useState<string | null>(null);
  const hotLayerRef = useRef<string | null>(null);
  /** Plate opacity: exactly how far the layer transition has progressed. Plates appear as layers rise and fade as they flatten. */
  const [plateAlpha, setPlateAlpha] = useState(0);
  const plateAlphaRef = useRef(0);
  const [viewport, setViewport] = useState({ zoom: 1, pan: { x: 0, y: 0 } });

  /** Layers that actually hold something in this data. If the profile declares two layers and this version has one, there are no "layers" to pick.
   *  Ask the host's `model`, not the union being drawn: after a scene the union still holds the tucked-away half of the previous version. */
  const layersHere = useMemo(() => {
    const has = new Set(model.nodes.map((n) => n.layer ?? profile.layers[0].id));
    return profile.layers.filter((l) => has.has(l.id));
  }, [model, profile.layers]);
  const view = useMemo(() => planeView(rawView, layersHere), [rawView, layersHere]);
  const flowLayers = view.flow ? view.layers : null;
  const buildForView = useCallback((version: GraphModel, past = false) =>
    buildElements(projectLayers(version, flowLayers, profile.layers[0].id), profile, { past }), [profile, flowLayers]);
  const diffSides = useMemo(() => (diff ? unionSides(diff) : null), [diff]);
  const elements = useMemo(() => buildForView(renderModel), [renderModel, buildForView]);
  const flowVersion = useMemo(() => rawView.flow && diffSides ? buildForView(diffSides.after) : null,
    [rawView.flow, diffSides, buildForView]);
  const flow = useMemo(() => {
    if (!rawView.flow) return null;
    const live = flowVersion?.elements ?? elements.elements.filter(el =>
      !el.classes?.split(' ').some(c => marksRef.current.gone.includes(c)));
    return flowTree(live);
  }, [rawView.flow, flowVersion, elements]);
  const flowRef = useRef(flow); flowRef.current = flow;
  const built = useMemo(() => {
    const delta = pendingRef.current;
    const old = flow && delta && unionSides(delta).before;
    return flowElements(elements, flow, old ? { previous: flowTree(buildForView(old).elements),
      added: marksRef.current.arrived, removed: marksRef.current.gone[0] } : undefined, flowVersion);
  }, [elements, flow, buildForView, flowVersion]);
  const resolved = useMemo(() => resolveView(renderModel, built.elements, view, profile.layers[0].id), [renderModel, built, view, profile.layers]);
  /** The stats line under the ⋯ menu: nodes and edges **visible right now**, counted the same way as the legend (data nodes,
   *  containers included; only data edges, containment is parent not an edge), minus what the view filters and the legend
   *  hides. With no filter and nothing hidden it equals the data totals. Nodes used to count "visible leaves" while edges
   *  counted "all data edges": two different bases that matched neither the legend nor the host's own counts. */
  const stats = useMemo(() => {
    const hn = new Set(view.hiddenNodeKinds ?? []), he = new Set(view.hiddenEdgeKinds ?? []);
    const seen = (id: string) => {
      const n = model.index.get(id);
      return !!n && resolved.visible.has(id) && !hn.has(n.kind ?? '');
    };
    let nodes = 0, edges = 0;
    for (const n of model.nodes) if (seen(n.id)) nodes++;
    for (const e of model.edges) if (!he.has(e.kind ?? '') && seen(e.source) && seen(e.target)) edges++;
    return { nodes, edges };
  }, [model, resolved, view.hiddenNodeKinds, view.hiddenEdgeKinds]);
  const oldIds = useMemo(() => diff && new Map([...diff.resolved].map(([old, id]) => [id, old])), [diff]);
  // Detail links use complete versions. Keep the same id namespace as the comparison columns.
  const fullPast = useMemo(() => {
    if (!scope.active || !scope.before) return diffSides?.before;
    const identity = props.sourceDiff ?? diff;
    if (!identity || ![...identity.resolved].some(([a, b]) => a !== b)) return scope.before;
    return unionSides({ ...identity, before: scope.before }).before;
  }, [scope.active, scope.before, diffSides, diff, props.sourceDiff]);
  const oldSubject = useMemo(() => {
    if (!diff || !diffSides || !target || !fullPast) return undefined;
    // Left-hand elements use union ids; URL resolution and profile fields belong to the original node.
    const oldId = 'node' in target && (oldIds?.get(target.node) ?? target.node);
    if (scope.active && !hasTarget(diffSides.before, target)) return undefined;
    return inspect(fullPast, target, oldId ? (scope.before ?? diff.before).index.get(oldId) : undefined);
  }, [diff, diffSides, fullPast, oldIds, target, scope.active, scope.before]);
  const currentSubject = useMemo(() => {
    if (scope.active && target && !hasTarget(diff?.after ?? scope.local, target)) return undefined;
    return inspect(scope.active ? editingModel : diff?.after ?? editingModel, target);
  }, [scope.active, scope.local, diff, editingModel, target]);
  const selected = useMemo<SelectedNode | null>(() => {
    const subject = target?.past ? oldSubject ?? currentSubject : currentSubject ?? oldSubject;
    const n = subject?.node;
    return n ? { id: n.id, label: n.label, kind: n.kind ?? '', layer: n.layer ?? profile.layers[0]?.id, parent: n.parent,
      order: n.order, origin: n.origin ?? null, container: !!subject!.children.length,
      detail: n.data ?? null } : null;
  }, [currentSubject, oldSubject, target, profile]);
  /** **The left column draws the old version's own element table, not the union.**
   *
   *  In the union, nodes present in both versions take the new version's content; drawing the left column from the union
   *  would show "new content on the old structure", both columns would be the same version, and that is exactly the
   *  question the two columns are meant to answer. Also the old version's containment edges are generated from **the old parents**; from the union even the left edges would be the new set.
   *
   *  Both element tables share one set of coordinates (`baseRef`) and one id namespace, so "unchanged things are the
   *  same pixel in both columns" still holds. */
  const pastElements = useMemo(() => pastRenderModel ? buildForView(pastRenderModel, true) : null,
    [pastRenderModel, buildForView]);
  // During a pass switch the mirror also carries exits. Measure its accepted version on its own.
  const pastVersion = useMemo(() => {
    const before = prevPastRef.current;
    return rawView.flow && before && pastRenderModel && before !== pastRenderModel
      ? buildForView(before, true) : null;
  }, [rawView.flow, pastRenderModel, buildForView]);
  const pastFlow = useMemo(() => rawView.flow && pastElements ? flowTree((pastVersion ?? pastElements).elements) : null,
    [rawView.flow, pastElements, pastVersion]);
  const pastBuilt = useMemo(() => pastElements && flowElements(pastElements, pastFlow, undefined, pastVersion),
    [pastElements, pastFlow, pastVersion]);
  const [measuredPast, setMeasuredPast] = useState<ReturnType<typeof placeFlow> | null>(null);
  const flowBefore = diff && flow && measuredPast?.tree === pastFlow ? measuredPast : null;
  // Validation reports on **the host's model**: during a transition half the union is "ghosts of the past", and reporting
  // problems on that would only scare people.
  const checks = useMemo(() => {
    if (props.checks) return props.checks;
    return props.issues ? { lint: props.issues } : validateModelBySource(editingModel, profile);
  }, [props.checks, props.issues, editingModel, profile]);
  const issues = useMemo(() => checks.review ? checks.lint.concat(checks.review) : checks.lint, [checks]);

  // Callbacks go through refs: an inline arrow from the host must not re-fire them on every render.
  const onIssuesRef = useRef(onIssues); onIssuesRef.current = onIssues;
  useEffect(() => { onIssuesRef.current?.(issues); }, [issues]);
  // The stylesheet must be in before the first layout: the toolbar measures things in a layout effect. Idempotent, injected once.
  injectCss();

  // Latest readings for async callbacks, without making them dependencies (that would rebuild the canvas for nothing).
  const viewRef = useRef(view); viewRef.current = view;
  // cy event handlers are registered once on mount; a direct closure would hold the mount frame's setView forever
  // (changing the view would wipe other changes made in between). Forward through a ref to get the latest.
  const setViewRef = useRef(setView); setViewRef.current = setView;
  const builtRef = useRef(built); builtRef.current = built;
  const resolvedRef = useRef(resolved); resolvedRef.current = resolved;
  const emphasisRef = useRef(emphasis); emphasisRef.current = emphasis;
  /** Semantic edges hidden by kind last time (one set for main, one for the mirror): next time only restore what should no longer hide, only hide what newly should. */
  const kindOffRef = useRef(new Set<string>());
  const mirrorKindOffRef = useRef(new Set<string>());
  const animateRef = useRef(animate); animateRef.current = animate;
  const diffRef = useRef(diff); diffRef.current = diff;
  const diffSidesRef = useRef(diffSides); diffSidesRef.current = diffSides;
  const diffLayoutRef = useRef(diffLayout); diffLayoutRef.current = diffLayout;
  const onDiffLayoutRef = useRef(onDiffLayout); onDiffLayoutRef.current = onDiffLayout;
  const matchKeyRef = useRef(matchKey); matchKeyRef.current = matchKey;
  const profileRef = useRef(profile); profileRef.current = profile;
  const presetRef = useRef(presetLayout); presetRef.current = presetLayout;
  const layoutModeRef = useRef(layoutMode); layoutModeRef.current = layoutMode;
  const onLayoutRef = useRef(onLayout); onLayoutRef.current = onLayout;
  /** The set last reported to `onLayout` (without the virtual root). */
  const reportedRef = useRef<Positions | null>(null);
  const onTransitionRef = useRef(onTransition); onTransitionRef.current = onTransition;
  const onBusyRef = useRef(onBusy); onBusyRef.current = onBusy;
  const nodeScaleRef = useRef(nodeScale); nodeScaleRef.current = nodeScale;
  const semanticOpacityRef = useRef(semanticOpacity); semanticOpacityRef.current = semanticOpacity;
  const labelSpacingRef = useRef(labelSpacing); labelSpacingRef.current = labelSpacing;
  const lookRef = useRef(lookProfile); lookRef.current = lookProfile;
  const themeRef = useRef(theme); themeRef.current = theme;
  const controlsRef = useRef(controls); controlsRef.current = controls;
  /** The whole stylesheet for right now. `scale` defaults to the slider; in diff mode both columns are 1 (they must be the same pixel).
   *  The canvas draws labels above the nodes. Cytoscape measures them for layout. */
  const sheetFor = useCallback((diffMode: boolean, scale?: number) => graphStyle(
    themeRef.current, lookRef.current,
    {
      diff: diffMode, nodeScale: diffMode ? 1 : scale ?? nodeScaleRef.current,
      overlayLabels: true, flow: !!flowRef.current,
    },
  ), []);

  /** Playing. **No new data is accepted until the scene ends** (see `onBusy`). */
  const busyRef = useRef(false);
  /** New data arrived while playing: one more scene is owed after the curtain. */
  const missedRef = useRef(false);
  /** A change needing relayout arrived while playing (layout / layoutMode / "Relayout" / fusion knobs): one more after the curtain.
   *  `force` = someone pressed "Relayout" among them. See `layoutNow`. */
  const owedLayoutRef = useRef<{ force: boolean } | null>(null);
  /** The relayout still owed at the curtain (`layoutNow` is defined after requestLayout, go through a ref). */
  const flushOwedRef = useRef<(() => void) | null>(null);
  /** The trigger for the owed scene: the prop did not change, so that effect has to run again by itself. */
  const [resume, setResume] = useState(0);
  const markBusy = useCallback((v: boolean) => {
    if (busyRef.current === v) return;
    busyRef.current = v;
    // Curtain up: clear hover immediately, no fade; during the scene every frame's opacity belongs to the transition.
    if (v) painterRef.current?.hover(null, true);
    onBusyRef.current?.(v);
  }, []);

  useEffect(() => () => markBusy(false), [markBusy]);

  /** Rename the previous frame (coordinates + label ledger) along with matching. `draft~X` became `X`, and the
   *  previous frame is recorded under the old name; without renaming it is "matched, but position starts from zero", which looks
   *  like a whole-graph relayout. Labels too: matched nodes would suddenly lose their text on frame 0. */
  const carryLastFrame = useCallback((resolved: Map<string, string>) => {
    if (!resolved.size) return;
    const carried: Positions = { ...dispRef.current };
    const book = labelsRef.current;
    for (const [oldId, unionId] of resolved) {
      const p = dispRef.current[oldId];
      if (p && !carried[unionId]) carried[unionId] = p;
      if (visibleFrameRef.current.has(oldId)) visibleFrameRef.current.add(unionId);
      const s = book.get(oldId);
      if (s && !book.has(unionId)) book.set(unionId, { ...s });
    }
    dispRef.current = carried;
  }, []);

  /* ── One data switch = one union transition ──────────────────────────────────────
   * When the model prop changes, it is not swapped directly: **the union of old and new** is mounted first; once layout
   * is done the scene plays, and afterwards the "past" half is tucked away. In diff mode the model already is the host's
   * union; do not wrap it again. */
  useEffect(() => {
    /* **No new data midway through a scene.** Swapping midway cuts the scene in half: fragments of the previous one are
     * still in mid-air while the whole union is replaced by another. So queue it and play after the curtain, keeping only
     * the latest; the versions in between were never drawn, and skipping them loses nothing. */
    // Entering or leaving comparison replaces the panes. The unmounted canvas cannot drain a queued switch.
    if (busyRef.current && !!diffRef.current === !!prevPastRef.current) { missedRef.current = true; return; }
    missedRef.current = false;
    setProfile(requestedProfile);
    const prev = prevModelRef.current;
    prevModelRef.current = model;
    const sameWorld = prevWorldRef.current === world;
    prevWorldRef.current = world;
    const spec = resolveSpec(animateRef.current);
    const sides = diffRef.current ? (diffSidesRef.current ?? unionSides(diffRef.current)) : null;
    /** Play nothing, just switch. */
    const settleNow = () => {
      pendingRef.current = null;
      pendingPastRef.current = null;
      pendingSkinsRef.current = [];
      leftRef.current = new Set();
      leftPastRef.current = new Set();
      setRenderModel(model);
      /* **This line cannot go.** It is the left column's "previous version" for the next switch; without it, the **first**
       * switch after entering compare mode has no previous version on the left, `pastStep` is null, and the right column
       * plays while the left jumps. That asymmetry is the hardest to spot: wrong once, right every time after.
       * Cleared when leaving compare mode, or the next entry would compare against a stale "previous version". */
      prevPastRef.current = sides ? sides.before : null;
      setPastRenderModel(sides ? sides.before : null);
    };
    /* **A new world (another profile = another dataset) is a blank page.** The "previous frame" coordinate table accumulates:
     * only things leaving in a transition get crossed out, and a world switch plays no transition, so the previous dataset's
     * coordinates stay in the table. Switching back later, the transition would start from those stale coordinates: the whole
     * graph flies in from somewhere unrelated, and the overview every dataset has (same id) crosses the picture each time. A world switch clears the table, everything appears in place. */
    if (!sameWorld || !model.nodes.length || !prev?.nodes.length) {
      dispRef.current = {};
      rawRef.current = {};
      visibleFrameRef.current.clear();
      framingRef.current = '';
      labelsRef.current = new Map();
      prevViewportRef.current = null;
    }
    /* An empty side has nothing to animate, and the empty view unmounts the canvas: going busy there would never end. */
    if (!spec || !prev || prev === model || !sameWorld || !model.nodes.length || !prev.nodes.length) { settleNow(); return; }

    /* ── Diff mode: **each side plays its own scene on one shared timeline** ──────────────────
     *
     * This used to return right here, so in diff mode switching a version "became new instantly": the instance was destroyed
     * and rebuilt, the old data was gone on the spot, and all that could play was a motion that was often zero. To play, both
     * versions must **be present together** as in browse mode: mount "old union ∪ new union", tuck the old half away after.
     *
     * But this union cannot come from `diffModels`: the host's union already carries `gb-added` /
     * `gb-removed` (meaning "this is a change"), and another layer of the same marks would be misread. `stepUnion` only
     * tracks presence, with its own `gb-step-*`, so the two stay separate.
     *
     * Same for the left column, except it compares **the old sides of both versions**. The two deltas differ but share one
     * timeline (one `sampleTransition`), so "both sides change together" is one sample feeding two places, not two animations. */
    if (sides) {
      const prevPast = prevPastRef.current;
      prevPastRef.current = sides.before;
      /* **Match with the host's `matchKey`, not verbatim ids.** `unionSides` renames old-side ids to the new side's
       * (`resolved`), so the same reference version has two names in "against A" and "against B". Verbatim comparison
       * would judge an untouched column "all in, all out" and fade the whole column out and in. */
      const step = stepUnion(prev, model, matchKeyRef.current);
      const pastStep = prevPast ? stepUnion(prevPast, sides.before, matchKeyRef.current) : null;
      // No entries or exits on either side, nodes or edges = no "presence" to play in this step. Positions may still change; planTransition
      // decides that itself (worth). This only avoids building two unions and rebuilding two instances for nothing.
      if (!stirs(step) && !(pastStep && stirs(pastStep))) { settleNow(); return; }
      /* **Coordinates are renamed with matching.** The previous frame is recorded under old names; without renaming it is
       * "matched, but position starts from zero", which looks like a whole-graph relayout. Both sides' rename tables are applied. */
      carryLastFrame(step.resolved);
      if (pastStep) carryLastFrame(pastStep.resolved);
      pendingRef.current = step;
      pendingPastRef.current = pastStep;
      marksRef.current = STEP_MARKS;
      pendingSkinsRef.current = planSkins(step, prev, model, requestedProfile);
      leftRef.current = new Set();
      leftPastRef.current = new Set();
      /* **Take the glows down the moment the switch starts.** They hug post-landing geometry (compound sizes, edge control
       * points) that changes every frame of the coming relayout + tween. Keeping them pins old marks onto a new graph,
       * and in between sit an instance rebuild and an async import, frames nobody controls. */
      setDiffGeom(EMPTY_GEOM);
      setPastGeom(EMPTY_GEOM);
      markBusy(true);
      setRenderModel(step.model);
      setPastRenderModel(pastStep ? pastStep.model : sides.before);
      return;
    }
    /* Reaching here means browse mode (the diff branch returned above). Clear the left column's books and switch the
     * mark vocabulary back to the `diffModels` set. */
    prevPastRef.current = null;
    setPastRenderModel(null);
    marksRef.current = DIFF_MARKS;
    const delta = diffModels(prev, model, { key: matchKeyRef.current });
    // Nothing changed at all: do nothing. No union, no rebuild, no relayout. **This is change detection**,
    // and it comes before any debounce: debounce stops "too frequent", this stops "nothing changed".
    // Edges count: a linking step changes no node, only adds edges, and that is the whole point of the step.
    if (!stirs(delta)) { settleNow(); return; }
    carryLastFrame(delta.resolved);
    pendingRef.current = delta;
    // The skin must be computed **here**: only now is the previous model still at hand (the next line replaces it).
    pendingSkinsRef.current = planSkins(delta, prev, model, requestedProfile);
    leftRef.current = new Set();
    // The gate closes until the curtain. The layout wait counts too: the screen holds the previous frame then, and it belongs to this switch.
    markBusy(true);
    setRenderModel(delta.model);
  }, [model, requestedProfile, world, resume]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Diff marks are drawn hugging the primitives, so they need a "post-landing geometry" snapshot (node boxes + changed edge paths).
   *  **Not updated during the tween**: marks chasing the animation could not keep up and would mean nothing; they match once after landing. */
  const [diffGeom, setDiffGeom] = useState<DiffGeometry>(EMPTY_GEOM);
  /** The left column's geometry. The columns have different visible sets, so compound sizes and edge control points differ; each is measured. */
  const [pastGeom, setPastGeom] = useState<DiffGeometry>(EMPTY_GEOM);

  /** The set of nodes that should be visible now. **Do not use the `:visible` selector**: cytoscape caches visible(),
   *  and querying right after changing display returns the previous round (which made subview tightening not work at all).
   *  resolveView's result is the source of truth and always right. */
  const visibleNodes = useCallback((cy: any) => {
    const { visible } = resolvedRef.current;
    const left = leftRef.current;
    return cy.nodes().filter((n: any) => visible.has(n.id()) && !left.has(n.id()));
  }, []);

  // Use drawable data nodes in the main pane. Synthetic roots, filtered kinds and
  // comparison ghosts would otherwise pull the surviving graph toward invisible anchors.
  const frameIds = useCallback((visible: any) => {
    const ids = new Set<string>();
    const hidden = new Set(viewRef.current.hiddenNodeKinds);
    visible.forEach((n: any) => {
      if (n.id() !== VIRTUAL_ROOT && !n.isParent() && !hidden.has(n.data('kind'))
        && !(diffRef.current && (n.hasClass('gb-removed') || n.hasClass('gb-merged')))) ids.add(n.id());
    });
    return ids;
  }, []);

  /** Fit to "visible nodes ∪ layer plates". cy.fit only knows nodes, and plates extend beyond the nodes by design;
   *  without merging them in half a plate gets cut off. */
  const fitAll = useCallback((cy: any, coll?: any) => {
    const vis = coll ?? visibleNodes(cy);
    const go = (box: { x1: number; y1: number; x2: number; y2: number }, padding: number) => {
      // Do not zoom small graphs too far: a dozen nodes filling the screen look like coins with headline labels, not like a graph.
      const w = cameraWidth(cy), h = cy.height(), bw = box.x2 - box.x1, bh = box.y2 - box.y1;
      if (w <= 0 || h <= 0 || bw <= 0 || bh <= 0) return;
      const zoom = Math.max(cy.minZoom(), Math.min(FIT_MAX_ZOOM, cy.maxZoom(), (w - 2 * padding) / bw, (h - 2 * padding) / bh));
      cy.viewport({ zoom, pan: { x: (w - zoom * (box.x1 + box.x2)) / 2, y: (h - zoom * (box.y1 + box.y2)) / 2 } });
    };
    const box = cy.scratch('_gbFlow')?.bounds;
    if (box) {
      go(box, controlsRef.current === false ? 30 : FIT_PAD);
      return;
    }
    if (!viewRef.current.planes || platesRef.current.length === 0) {
      /* **Framing has one basis: the visible nodes.**
       *
       * It cannot fall back to `cy.fit()` (no collection = every element): during a transition "the half about to leave" is not
       * display:none yet and sits at the previous version's coordinates (the median move of one step is four digits), so framing
       * that box gives a big empty area.
       *
       * There used to be a `cy.fit()` fast path for "no filter and no exits", so **one graph had two bases**, and which one
       * depended on **whether the previous step had exits**: 1→2 had 17 exits → the camera it left used the node basis;
       * right after, 2→3 had none → it measured the all-elements basis (edges and edge labels included). The two boxes differ,
       * and "did the previous step have exits" has nothing to do with "how should this step be framed": the previous scene leaked into this one.
       * One basis makes framing a pure function of the visible set. */
      // Padding must leave room for the top-left toolbar row (36 high + 12 margin), or nodes at the top hide under the search box.
      if (vis.length) go(vis.boundingBox(), controlsRef.current === false ? 24 : FIT_PAD);
      return;
    }
    const nb = vis.boundingBox();
    let [x1, y1, x2, y2] = [nb.x1, nb.y1, nb.x2, nb.y2];
    for (const p of platesRef.current) for (const [x, y] of p.points) {
      x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x); y2 = Math.max(y2, y);
    }
    go({ x1, y1, x2, y2 }, controlsRef.current === false ? 24 : FIT_PAD);
  }, [visibleNodes]);

  /** What to spotlight: the host's spotlighted classes (`emphasis`) override search hits; the rest dims (same as hover) and their
   *  labels rank first. The tucked-away half does not count. */
  const respot = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    const em = emphasisRef.current;
    let ids = resolvedRef.current.hits;
    const hot = hotLayerRef.current;
    if (hot) {
      // A highlighted layer wins over search and emphasis while it lasts: that layer, and the edges inside it.
      const lid = (id: string) => layerOfRef.current.get(id) ?? profileRef.current.layers[0]?.id;
      ids = new Set();
      cy.nodes().forEach((n: any) => { if (lid(n.id()) === hot) ids.add(n.id()); });
      cy.edges().forEach((e: any) => { if (ids.has(e.source().id()) && ids.has(e.target().id())) ids.add(e.id()); });
    } else if (em?.nodeKinds?.length || em?.edgeKinds?.length) {
      const nk = new Set(em.nodeKinds ?? []), ek = new Set(em.edgeKinds ?? []);
      ids = new Set();
      if (nk.size) cy.nodes().forEach((n: any) => { if (nk.has(n.data('kind'))) ids.add(n.id()); });
      if (ek.size) cy.edges().forEach((e: any) => {
        if (ek.has(e.data('kind'))) { ids.add(e.id()); ids.add(e.source().id()); ids.add(e.target().id()); }
      });
    }
    const left = leftRef.current;
    painterRef.current?.spotlight(ids.size ? new Set([...ids].filter((id) => !left.has(id))) : null);
  }, []);

  const spotlightLayer = useCallback((layer: string | null) => {
    if (hotLayerRef.current === layer) return;
    hotLayerRef.current = layer;
    setHotLayer(layer);
    respot();
  }, [respot]);

  const planeGeometry = useRef<{
    raw: Positions; layers: GraphProfile['layers']; membership: Map<string, string>;
    selection: string; dims: typeof dimsRef.current; sample: ReturnType<typeof preparePlanes>;
  } | null>(null);
  const projectAt = useCallback((raw: Positions, t: number, selected = viewRef.current.layers): { positions: Positions; plates: Plate[] } => {
    const layers = profileRef.current.layers, membership = layerOfRef.current, dims = dimsRef.current;
    if (layers.length < 2) return { positions: { ...raw }, plates: [] };
    const selection = JSON.stringify(selected ?? null);
    let geometry = planeGeometry.current;
    if (!geometry || geometry.raw !== raw || geometry.layers !== layers || geometry.membership !== membership || geometry.dims !== dims || geometry.selection !== selection) {
      geometry = { raw, layers, membership, dims, selection,
        sample: preparePlanes(raw, membership, layers, {}, null, dims, selected && new Set(selected)) };
      planeGeometry.current = geometry;
    }
    return geometry.sample(t);
  }, []);
  const showPlates = useCallback((plates: Plate[], alpha: number) => {
    platesRef.current = plates;
    plateAlphaRef.current = alpha;
    setPlates(plates);
    setPlateAlpha(alpha);
    if (hotLayerRef.current && (alpha <= 0.01 || !plates.some((p) => p.layer === hotLayerRef.current))) {
      spotlightLayer(null);
    }
  }, [spotlightLayer]);

  /* ── Visibility: every action of a view switch lives here, never touching the instance or the element set ────────── */
  const applyView = useCallback((opts?: { fit?: boolean }) => {
    const cy = cyRef.current;
    if (!cy) return;
    const v = viewRef.current;
    const { visible, hits } = resolvedRef.current;
    const filtering = isFiltering(v);
    const left = leftRef.current;

    cy.batch(() => {
      if (!filtering) cy.nodes().removeStyle('display');
      else cy.nodes().forEach((n: any) => n.style('display', visible.has(n.id()) ? 'element' : 'none'));
      cy.nodes('.gb-hit').removeClass('gb-hit');
      for (const id of hits) cy.$id(id).addClass('gb-hit');
      /* Hide by kind. With a painter present it owns this (display untouched, being brought out is instant, see mute in paint.ts);
       * without a painter (compare columns, readability field off) there is no "brought out", so hide by kind directly. */
      const hn = new Set(v.hiddenNodeKinds ?? []), he = new Set(v.hiddenEdgeKinds ?? []);
      const byPainter = !diffRef.current;
      if (!byPainter && hn.size) cy.nodes().forEach((n: any) => { if (hn.has(n.data('kind'))) n.style('display', 'none'); });
      kindOffRef.current = hideEdgesByKind(cy, byPainter ? new Set() : hn, byPainter ? new Set() : he, kindOffRef.current);
      painterRef.current?.mute(byPainter ? [...hn] : [], byPainter ? [...he] : []);
      cy.edges('.crosslayer').toggleClass('gb-planes', !!v.planes);
      /* The half tucked away after a transition: same path as view filtering (only display), so neither an instance
       * rebuild nor a relayout. That is why "removal" is cheap enough to need no new mechanism.
       * **Last in the whole batch**: the passes above write display wholesale by class or by collection, and in one
       * batch the last write wins. What is tucked away must have the last word. */
      for (const id of left) cy.$id(id).style('display', 'none');
      // The passes above wrote display wholesale by class / collection, so the past half must be hidden again (see hideGhosts).
      if (diffRef.current) hideGhosts(cy);
    });
    respot();

    /* Keep plates in sync with the selected stack. */
    if (v.planes && planeTRef.current > 0 && Object.keys(rawRef.current).length) {
      showPlates(litPlates(projectAt(rawRef.current, planeTRef.current).plates, shownIn(v)), plateAlphaRef.current);
    }

    const vis = visibleNodes(cy);
    if (!busyRef.current) visibleFrameRef.current = frameIds(vis);
    if (opts?.fit !== false) fitAll(cy, vis);
  }, [fitAll, visibleNodes, respot, projectAt, showPlates, frameIds]);

  /** Note "someone just touched it": breathing only runs while nobody does; this is the only criterion. */
  const touchInteraction = useCallback(() => { lastInteractionRef.current = Date.now(); }, []);

  /** A scene is playing: a switch from acceptance to curtain (including the layout wait), or any tween (including layer raise / flatten). */
  const labelsFrozen = useCallback(() => busyRef.current || tweenRef.current != null || planeTweenRef.current != null, []);

  /** Measure text width (screen px). The verdict needs the box width to judge right, and "what is judged" must be "what is drawn",
   *  so it measures with the drawing font instead of estimating. */
  const measureLabel = useCallback((text: string, px: number, bold = false): number => {
    let m = measureRef.current;
    if (!m) m = measureRef.current = { ctx: document.createElement('canvas').getContext('2d'), cache: new Map() };
    const key = `${bold ? 'b' : ''}${px}|${text}`;
    let w = m.cache.get(key);
    if (w === undefined) {
      if (!m.ctx) return text.length * px * 0.56;
      m.ctx.font = labelCss(px, bold);
      w = m.ctx.measureText(text).width;
      m.cache.set(key, w);
    }
    return w;
  }, []);

  /** The part of the name shown on the graph: truncated with "…" beyond `LABEL_MAX_EM` font sizes. Judging and drawing both use it,
   *  so the boxes match. Binary search for the longest prefix, cached by font size. */
  const fitCache = useRef(new Map<string, string>());
  const fitLabel = useCallback((text: string, px: number, bold = false): string => {
    const max = px * LABEL_MAX_EM;
    if (measureLabel(text, px, bold) <= max) return text;
    const key = `${bold ? 'b' : ''}${px}|${text}`;
    const hit = fitCache.current.get(key);
    if (hit !== undefined) return hit;
    const chars = [...text];
    let lo = 0, hi = chars.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (measureLabel(chars.slice(0, mid).join('').trimEnd() + '…', px, bold) <= max) lo = mid; else hi = mid - 1;
    }
    const out = chars.slice(0, lo).join('').trimEnd() + '…';
    fitCache.current.set(key, out);
    return out;
  }, [measureLabel]);

  /** A node's on-screen radius: label placement and drawing both avoid it. In browse mode nodes are drawn by paint.ts, and from far
   *  away heavy nodes are bigger than the stylesheet says (see HOLD_LEAF there), so use the drawn size. */
  const dotRadius = (ele: any): number =>
    Math.max(ele.renderedOuterHeight() / 2, painterRef.current?.radiusOf(ele.id()) ?? 0);

  /**
   * Draw text from the ledger onto the upper layer. Redrawn on every cytoscape redraw (pan, zoom, nodes moving in a tween):
   * positions are asked from cytoscape each time, so text always sticks to its node with no coordinate tracking of its own.
   * Opacity = the ledger opacity × the node's actual opacity right now (nodes fading in a transition take their text along).
   */
  const drawLabels = useCallback((cy: any) => {
    const lane = laneOf(cy);
    const cv = lane.canvas.current;
    if (!cv || !cy || cy.destroyed()) return;
    // Follow the renderer's committed size. While the host resizes, both bitmaps keep the same pixel scale.
    const { width: w, height: h } = cy.size();
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`; cv.style.height = `${h}px`;
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const th = themeRef.current;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const [id, s] of lane.book.current) {
      if (s.o <= 0) continue;
      const ele = cy.$id(id);
      if (ele.empty() || !ele.visible()) continue;
      // Things in focus (hovered, its neighbors, selected) lose all translucency; the rest stay at 70% and dim along with
      // their nodes on hover.
      const painter = painterRef.current;
      const focused = ele.selected() || ele.hasClass('gb-preview-hop') || !!painter?.focused(id);
      const a = smoothstep(s.o) * ele.effectiveOpacity() * (focused ? 1 : LABEL_ALPHA * (painter?.dimOf(id) ?? 1));
      if (a < 0.02) continue;
      const p = ele.renderedPosition();
      const b = labelBox(p.x, p.y, dotRadius(ele), s.f, s.w, s.side);
      // Color is asked every frame: during a reskin nodes change color and the halo follows (a new color is a new sprite).
      const sp = labelSprite(fitLabel(ele.data('label') ?? '', s.f, ele.selected()), s.f, ele.selected(), tintOf(ele.pstyle('background-color').value), th, dpr,
        markOf(diffRef.current?.byId.get(id)?.kind));
      ctx.globalAlpha = a;
      ctx.drawImage(sp, b.x - sp.cssW / 2, b.y + 0.5 - sp.cssH / 2, sp.cssW, sp.cssH);
    }
    ctx.globalAlpha = 1;
  }, [fitLabel]);

  /** Fade loop: each frame nudges every label's opacity toward its verdict and redraws if anything changed; stops when all arrive.
   *  Opacity is continuous: a verdict changed midway turns back from midway instead of jumping to the start. */
  const runLabelFade = useCallback(() => {
    if (labelRafRef.current != null) return;
    let last = performance.now();
    const step = (now: number) => {
      labelRafRef.current = null;
      const k = Math.max(0, now - last) / LABEL_FADE_MS;
      last = now;
      let any = false;
      for (const cy of [cyRef.current, mirrorRef.current]) {
        if (!cy || cy.destroyed()) continue;
        let moved = false;
        for (const s of laneOf(cy).book.current.values()) {
          if (s.next && s.o === 0) { s.side = s.next; s.next = undefined; s.t = 1; }
          if (s.o === s.t) continue;
          s.o = s.t > s.o ? Math.min(s.t, s.o + k) : Math.max(s.t, s.o - k);
          moved = true;
        }
        if (moved) { drawLabels(cy); any = true; }
      }
      if (!any) return;
      labelRafRef.current = requestAnimationFrame(step);
    };
    labelRafRef.current = requestAnimationFrame(step);
  }, [drawLabels]);

  /**
   * Re-verdict: measure the viewport, score every present node, place greedily, record verdicts in the ledger for the fade loop to play.
   * Labels already shown get the hysteresis bonus; while `breathing` a slow phase drift is added too. Both go through one
   * `bias`, so breathing is not a separate animation, it just lets the inequality flip now and then.
   */
  const replanLabels = useCallback((cy: any, breathing = false) => {
    if (cy.destroyed()) return;
    const { width: w, height: h } = cy.size();
    if (!w || !h) return;
    const t0 = performance.now();
    const lane = laneOf(cy);
    const book = lane.book.current;
    const changed = diffRef.current?.byId;
    const inputs: LabelInput[] = [];
    const bias = new Map<string, number>();
    const hovered = painterRef.current?.hoveredId() ?? null;
    const painterNow = painterRef.current;
    cy.nodes().forEach((n: any) => {
      if (!n.visible()) return;
      // Hidden ones (not brought out) get no label and take nobody's place.
      if (painterNow?.hidden(n.id())) return;
      const id = n.id(), p = n.renderedPosition();
      const fontPx = labelFontOf(n.data('leaves') ?? 0);
      const label = fitLabel(n.data('label') ?? '', fontPx, n.selected());
      inputs.push({
        id, sx: p.x, sy: p.y, r: dotRadius(n), share: n.data('share') ?? 0,
        label, fontPx, w: measureLabel(label, fontPx, n.selected()),
        // In box mode a container is an area that should hold text; only points are obstacles.
        obstacle: n.isChildless(),
        side: book.get(id)?.next ?? book.get(id)?.side ?? n.data('flowLabelSide'),
        // The selected and the hovered one: name always shown. Search hits only get a bonus (see below): forcing hundreds of hits
        // would pile into a heap, the same problem as a large hovered cluster.
        pinned: n.selected() || id === hovered || n.hasClass('gb-preview'),
      });
      const held = book.get(id);
      // The hovered hop and search hits are not forced (forcing a large cluster piles it up); they get a bonus to rank first, and those that do not fit still yield.
      const b = (held && (held.t === 1 || held.next) ? LABEL_HOLD : 0)
        + (painterRef.current?.focused(id) || n.hasClass('gb-preview-hop') ? HOVER_BOOST : 0)
        + (changed?.has(id) ? CHANGE_BOOST : 0)
        + (breathing ? BREATH_AMPLITUDE * Math.sin(breathPhaseRef.current * 0.6 + idPhase(id)) : 0);
      if (b) bias.set(id, b);
    });
    const plan = planLabels(inputs, { viewport: { w, h }, padding: labelSpacingRef.current, bias });
    // Absent (invisible) ones leave the ledger: back on stage they fade in again from dark.
    const next = new Map<string, LabelState>();
    for (const [id, p] of plan) {
      const was = book.get(id);
      const o = was?.o ?? 0;
      // A lit label switched sides: fade out in place first, then light up at the new spot (the fade loop does the second half),
      // rather than jumping to the other side of the node. Dark labels go to the new spot directly.
      next.set(id, was && o > 0 && p.opacity === 1 && was.side !== p.side
        ? { o, t: 0, f: p.fontPx, w: p.w, side: was.side, next: p.side }
        : { o, t: p.opacity, f: p.fontPx, w: p.w, side: p.side });
    }
    lane.book.current = next;
    replanCostRef.current = performance.now() - t0;
    drawLabels(cy);
    runLabelFade();
  }, [drawLabels, runLabelFade, measureLabel, fitLabel]);

  /** Every viewport move lands here, coalesced by rAF (one drag / zoom only computes the final frame). While a scene plays there is
   *  no re-verdict: labels follow nodes via cytoscape's render event. Frozen or not is checked **when this frame actually runs**:
   *  one scheduled at the curtain runs after the show is over, and that is the one re-verdict. */
  const scheduleReadability = useCallback((cy: any) => {
    if (readabilityRafRef.current != null) return;
    readabilityRafRef.current = requestAnimationFrame(() => {
      readabilityRafRef.current = null;
      if (cyRef.current !== cy || cy.destroyed() || labelsFrozen()) return;
      replanLabels(cy);
      // The diff left column is judged too: both columns share one viewport, a move in one is a move in both.
      const m = mirrorRef.current;
      if (diffRef.current && m && !m.destroyed()) replanLabels(m);
    });
  }, [labelsFrozen, replanLabels]);

  /** Entry for viewport events: if a re-verdict is cheap, follow every frame (as above); if expensive, judge once after it stops. */
  const scheduleViewportReadability = useCallback((cy: any) => {
    if (replanCostRef.current <= LABEL_REPLAN_BUDGET_MS) { scheduleReadability(cy); return; }
    if (settleTimerRef.current != null) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      if (cyRef.current === cy && !cy.destroyed()) scheduleReadability(cy);
    }, LABEL_SETTLE_MS);
  }, [scheduleReadability]);

  /**
   * Hover: focus one element plus its hop: for a node that is the node, its neighbors and connected edges; for an edge, the edge and both ends.
   * Focused names are always shown and lose all translucency; the rest **dims only slightly** (selected nodes too: they stand out
   * through the selection halo). How it plays on screen is in paint.ts: the whole graph times an opacity, the hop drawn again
   * on top, no element style changed. **Browse mode only**: diff columns are two instances, and dimming one column would break
   * "unchanged things are the same pixel in both columns" (and drawing there is not paint.ts's business anyway).
   */
  const applyHover = useCallback((cy: any, target: any | null, fade = true) => {
    const painter = painterRef.current;
    if (cy.destroyed() || !painter) return;
    painter.hover(diffRef.current ? null : target, !fade);
    // The forced set changed: re-verdict right away (no rAF wait), so labels follow the hand.
    if (!diffRef.current && !labelsFrozen()) replanLabels(cy);
  }, [labelsFrozen, replanLabels]);

  const emphasisKey = JSON.stringify(emphasis ?? null);
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || cy.destroyed() || diffRef.current) return;
    respot();
    if (!labelsFrozen()) replanLabels(cy);
  }, [emphasisKey, respot, labelsFrozen, replanLabels]);

  const cancelHoverTimer = useCallback(() => {
    if (hoverTimerRef.current != null) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
  }, []);

  const highlight = useCallback((cy: any, target: PreviewTarget | null, touch: boolean) => {
    cancelHoverTimer();
    const apply = () => {
      hoverTimerRef.current = null;
      if (cy.destroyed()) return;
      // A scene can start or a plate can disappear while waiting for mouse dwell.
      const frozen = labelsFrozen();
      const hit = frozen ? null : target;
      const layer = typeof hit === 'string' && plateAlphaRef.current > 0.01 &&
        platesRef.current.some((p) => p.layer === hit) ? hit : null;
      spotlightLayer(layer);
      const element = hit && typeof hit !== 'string' && !hit.removed() ? hit : null;
      if (touch) {
        cy.batch(() => {
          cy.$('.gb-preview, .gb-preview-hop').removeClass('gb-preview gb-preview-hop');
          if (element && diffRef.current) {
            element.addClass('gb-preview');
            (element.isNode() ? element.closedNeighborhood() : element.connectedNodes()).addClass('gb-preview-hop');
          }
        });
        if (diffRef.current) { replanLabels(cy); drawLabels(cy); return; }
      }
      applyHover(cy, element, !frozen);
    };
    // Touch explores immediately. A mouse dwells on its first target and gets a
    // grace period over gaps. Once focused, every kind of target switches directly.
    const focused = hotLayerRef.current != null || painterRef.current?.hoveredId() != null;
    if (touch || labelsFrozen() || (target != null && focused)) apply();
    else hoverTimerRef.current = setTimeout(apply, target == null ? HOVER_OUT_MS : HOVER_IN_MS);
  }, [cancelHoverTimer, labelsFrozen, spotlightLayer, applyHover, replanLabels, drawLabels]);

  /** Idle breathing: a self-rescheduling setTimeout chain, not a permanent RAF loop. When nobody is watching the cost is
   *  "compute once every few seconds", not "compute every frame". The same discipline as "no permanent animation" for the
   *  diff overlay in style.ts, kept a cheaper way: a low-frequency timer instead of a frame loop, yielding at once to any
   *  interaction or scene. */
  const armBreath = useCallback((cy: any) => {
    if (breathTimerRef.current != null) return;
    const tick = () => {
      breathTimerRef.current = null;
      const live = cyRef.current;
      if (!live || live !== cy || live.destroyed() || diffRef.current) return;
      const idleFor = Date.now() - lastInteractionRef.current;
      if (idleFor < BREATH_IDLE_MS) {
        breathTimerRef.current = setTimeout(tick, BREATH_IDLE_MS - idleFor);
        return;
      }
      if (!labelsFrozen()) {
        breathPhaseRef.current += 1;
        replanLabels(live, true);
      }
      breathTimerRef.current = setTimeout(tick, BREATH_INTERVAL_MS);
    };
    breathTimerRef.current = setTimeout(tick, BREATH_IDLE_MS);
  }, [labelsFrozen, replanLabels]);

  /* Pure look changes (theme, palette, node size) only swap the stylesheet: no rebuild, no relayout. cytoscape keeps inline values on
   * elements when swapping (keepBypasses), so the transition's frame 0 and the label channel stay as they are. */
  useEffect(() => {
    const cy = cyRef.current;
    if (cy && !cy.destroyed()) cy.style(sheetFor(!!diffRef.current));
    const m = mirrorRef.current;
    if (m && !m.destroyed()) m.style(sheetFor(true));
    if (cy && !cy.destroyed()) scheduleReadability(cy);
  }, [lookProfile.nodePalette, lookProfile.edgePalette, lookProfile.nodeSize, lookProfile.edgeWidth, theme, nodeScale,
    sheetFor, scheduleReadability]);

  /* Semantic edge strength: one redraw only. */
  useEffect(() => { painterRef.current?.repaint(); }, [semanticOpacity]);

  /* Label spacing is a pure verdict parameter: no stylesheet swap, just a re-verdict. */
  useEffect(() => {
    const cy = cyRef.current;
    if (cy && !cy.destroyed()) scheduleReadability(cy);
  }, [labelSpacing, scheduleReadability]);

  /**
   * Arm the **mirror**: form the four groups of the "presence" channel and write their base points.
   *
   * Shares `presenceGroups` with the main instance because both face the same problem, each comparing its own
   * version. The mirror has no reskin path (the left column's skin is fixed by its own element table), so only presence.
   * Returns the undo key; without a mirror returns null, and `syncMirror` aligns it in one go at the curtain.
   */
  const armMirror = useCallback((live: boolean) => {
    const m = mirrorRef.current;
    if (!m || m.destroyed()) return null;
    const groups = presenceGroups(m, live, marksRef.current);
    m.batch(() => { for (const n of FADE_NAMES) groups[n].style('opacity', FADE_BASE[n]); });
    return {
      groups,
      disarm: () => {
        try {
          if (m.destroyed()) return;
          m.batch(() => { for (const n of FADE_NAMES) groups[n].removeStyle('opacity'); });
        } catch { /* the instance may already be gone */ }
      },
    };
  }, []);

  /** Copy three things from the main instance to the mirror: coordinates, visibility, viewport. **No fit**: sharing one framing
   *  is the only value of two columns, and a mirror framing itself would throw that away. */
  const syncMirror = useCallback(() => {
    const m = mirrorRef.current;
    if (!m || m.destroyed()) return;
    const cy = cyRef.current;
    const { visible } = resolvedRef.current;
    const filtering = isFiltering(viewRef.current);
    m.batch(() => {
      /* **During a tween coordinates belong to the frame loop.** `syncMirror` is called on mirror mount and view changes, including during a switch; `baseRef` then still holds the previous round's target coordinates,
       * and writing them would yank the moving left column back to the previous frame. */
      if (!busyRef.current) {
        m.nodes(':childless').forEach((n: any) => { const p = baseRef.current[n.id()]; if (p) n.position(p); });
      }
      /* **Always write display explicitly, never removeStyle.** Measured: after `removeStyle('display')`
       * the `node.flat.container` nodes report `visible()` false (the inline value is gone and so is the computed
       * one), so no container on the left is drawn; and once both ends of a containment edge are invisible,
       * cytoscape does not draw the edge either. That is how **the left column ended up with no edges at all**.
       * Writing explicit values does not depend on that fallback path. */
      m.nodes().forEach((n: any) => n.style('display', !filtering || visible.has(n.id()) ? 'element' : 'none'));
      // The mirror is compare mode's left column and has no painter: hide by kind directly (same rule as the right column, see applyView).
      const hn = new Set(viewRef.current.hiddenNodeKinds ?? []), he = new Set(viewRef.current.hiddenEdgeKinds ?? []);
      if (hn.size) m.nodes().forEach((n: any) => { if (hn.has(n.data('kind'))) n.style('display', 'none'); });
      mirrorKindOffRef.current = hideEdgesByKind(m, hn, he, mirrorKindOffRef.current);
      /* No need to hide "only in new": the left column draws **the old version's own element table**, those are not even present.
       * But after the scene the leaving half of this switch is tucked away: the same thing as the right column's `leftRef`.
       * **Last**: in one batch the last write wins. */
      for (const id of leftPastRef.current) m.$id(id).style('display', 'none');
    });
    if (cy && !cy.destroyed()) {
      syncingRef.current = true;
      m.viewport(readViewport(cy));
      syncingRef.current = false;
    }
    /* **No geometry published before the scene ends.** `syncMirror` is called on mirror mount and view changes, including during a switch. What gets measured then is half-done ("new elements still piled at the
     * origin, old ones at the previous frame"); publishing it would paste the glows just taken down back onto a moving graph.
     * The curtain's `syncMirror` runs after `markBusy(false)`, so it still publishes. */
    if (!busyRef.current) setPastGeom(measureDiffGeom(m, leftPastRef.current));
  }, []);

  /* ── Transition: pour coordinates in, interpolated ─────────────────────────────────────────
   *
   * cytoscape's animation API is not used anywhere. Coordinates are computed by the library and poured in (preset),
   * so "motion" is pouring the interpolated result every frame. That also sidesteps `eles.layout({animate:true})`
   * silently failing (see the end of the README), because cytoscape is never asked to move anything itself.
   *
   * Only leaves are poured: compound parent boxes are derived by cytoscape from their children, so boxes growing / reshaping /
   * merging come for free. */
  /** Someone moved the camera mid-flight (wheel, drag, another search): stop right there, the hand beats the animation. */
  const cancelFly = useCallback(() => {
    if (flyRef.current != null) { cancelAnimationFrame(flyRef.current); flyRef.current = null; }
  }, []);

  const flyViewport = useCallback((cy: any, goal: Viewport) => {
    cancelFly();
    const view = readViewport(cy);
    if (view.zoom === goal.zoom && view.pan.x === goal.pan.x && view.pan.y === goal.pan.y) return;
    if (!resolveSpec(animateRef.current)) { cy.viewport(goal); return; }
    // Use one coordinate frame throughout, even while the drawer is resizing the canvas.
    const w = cameraWidth(cy) || 1, h = cy.height() || 1;
    const path = zoomPath(toRect(view, w, h), toRect(goal, w, h));
    const duration = Math.min(FLY_MS.max, Math.max(FLY_MS.min, path.S * FLY_MS_PER_S));
    const start = performance.now();
    const frame = (now: number) => {
      flyRef.current = null;
      if (cy.destroyed()) return;
      const k = Math.min(1, (now - start) / duration);
      cy.viewport(k === 1 ? goal : toView(path.at(easeInOut(k)), w, h));
      if (k < 1) flyRef.current = requestAnimationFrame(frame);
    };
    flyRef.current = requestAnimationFrame(frame);
  }, [cancelFly]);

  const closeDetails = useCallback(() => {
    const camera = trailRef.current[0]?.returnView;
    cancelFly();
    setTrail([]);
    const cy = cyRef.current;
    if (camera && cy && !cy.destroyed()) flyViewport(cy, camera);
  }, [cancelFly, flyViewport]);

  // The inspector owns one identity in the same namespace as the two canvases.
  // Only actual selection changes paint rings; hover and touch previews stay local.
  const selectEle = useCallback((el: any | null, frame = false) => {
    if (!el || el.empty?.() || el.id() === VIRTUAL_ROOT) { closeDetails(); return; }
    const past = el.cy() === mirrorRef.current;
    const ui = controlsRef.current;
    const returnView = trailRef.current[0]?.returnView ?? (ui && ui.detailPanel !== false ? readViewport(el.cy()) : undefined);
    const item: InspectTarget = el.isNode() ? { node: el.id(), past }
      : { edge: { source: el.data('source'), target: el.data('target'), kind: el.data('kind') }, past };
    setTrail([{ item, returnView }]);
    if (frame) flyToRef.current(item);
  }, [closeDetails]);
  const syncSelection = useCallback((cy: any, item?: InspectTarget) => {
    if (!cy || cy.destroyed()) return;
    const match = item && inspectionElement(cy, item);
    cy.batch(() => {
      cy.$(':selected').difference(match || cy.collection()).unselect();
      if (match?.length && match.visible()) match.select();
    });
  }, []);
  const targetRef = useRef(target); targetRef.current = target;
  useEffect(() => {
    syncSelection(cyRef.current, target);
    syncSelection(mirrorRef.current, target);
  }, [target, liveCy, syncSelection]);

  const cancelFrames = useCallback(() => {
    const tw = tweenRef.current;
    if (tw) { cancelAnimationFrame(tw.raf); clearTimeout(tw.safety); tweenRef.current = null; }
  }, []);



  /**
   * **Write this transition's frame 0 to the canvas, then wait.**
   *
   * It does three things, none needing coordinates: form the four "presence" groups, compute the reskin style tweens, and
   * write both channels' **base points** (entering opacity=0, leaving opacity=1, reskins covered with old values). So in the
   * frames between the union mounting and the layout finishing, the picture is identical to the last frame before the switch:
   * a slower layout only lingers longer on the previous frame, instead of first flashing "the new stuff is already here".
   *
   * Groups and tweens are computed once and used directly by the frame loop.
   */
  const armTransition = useCallback((cy: any, live = true) => {
    armedRef.current?.disarm();
    /* **Read, do not consume.** Arming may happen more than once: toggling boxes / lines before layout finishes rebuilds the instance
     * and arms again. Consuming it would leave the second arm an empty skin list, so positions and opacity play while the reskinned
     * batch jumps to its new color on frame 0. This list lives and dies with the delta and is rewritten by that effect on each switch.
     * Likewise when `live` is false (layout algorithm changed, "Recompute" pressed) none of it should be used: it is left over from
     * the **previous** switch. */
    const changes = live ? pendingSkinsRef.current : [];
    const marks = marksRef.current;
    const groups = presenceGroups(cy, live, marks);
    const skins = planSkinTweens(cy, changes);
    cy.batch(() => {
      /* These are **absolute values** and override the stylesheet's opacity for these elements. One known edge case: in 2.5D
       * `edge.crosslayer.gb-planes` is normally 0.55 and on exit first brightens to 1 before fading. Fixing it would mean
       * reading each element's own base opacity, exactly the kind of code rule ④ forbids. Not worth it; noted here. */
      for (const n of FADE_NAMES) groups[n].style('opacity', FADE_BASE[n]);
      // Interpolatable ones take p=0 (the old value); those with no in-between get the old value directly.
      for (const g of skins) g.eles.style({ ...sampleSkinStyle(g.tween, 0), ...g.steps });
    });
    const disarm = () => {
      if (armedRef.current?.disarm === disarm) armedRef.current = null;
      try {
        if (cy.destroyed()) return;
        cy.batch(() => {
          for (const n of FADE_NAMES) groups[n].removeStyle('opacity');
          // Inline styles sit above classes, so removing them is correct; no "switch back" fix-up needed.
          for (const g of skins) g.eles.removeStyle(g.props);
        });
      } catch { /* the instance may be gone; then there is nothing to give back */ }
    };
    const armed = { groups, skins, changes, disarm };
    armedRef.current = armed;
    return armed;
  }, []);

  /** Write a set of coordinates to the canvas and update the "what is on screen" ledger. */
  const applyPositions = useCallback((cy: any, pos: Positions, settle: boolean) => {
    cy.batch(() => {
      cy.nodes(':childless').forEach((n: any) => { const p = pos[n.id()]; if (p) n.position(p); });
    });
    // Only diff mode needs this geometry; measuring otherwise is wasted (and not cheap on large graphs).
    // Measure only after landing: mid-tween measuring cannot keep up and means nothing, and compound sizes and edge control
    // points are not final until the children finish moving.
    if (settle && diffRef.current) setDiffGeom(measureDiffGeom(cy, leftRef.current));
  }, []);

  /** Land directly, no animation. */
  const settleTo = useCallback((cy: any, target: Positions, after?: () => void) => {
    dispRef.current = { ...target };
    applyPositions(cy, target, true);
    after?.();
  }, [applyPositions]);

  /**
   * Play one union transition.
   *
   * Wall-clock time is **the only input**; all three channels are pure functions of it:
   *   position   base + Σ(track progress × vector); base is the previous frame's position, the end is always the union coordinates
   *   presence   four envelopes, each `base + Σ(track progress × increment)`, four batch style calls per frame
   *   look       old skin → new skin, progress is the "arrive" track (rule ③)
   *
   * The **frame 0 of the last two is not written here** but in `armTransition`, the moment the union mounts.
   * This only plays from frame 0 on.
   *
   * The camera rides the same timeline as the content: open up to the union framing, then close in to the new framing (open / close legs).
   */
  const playTransition = useCallback((
    cy: any, union: Positions,
    /** @param cameraPlaced the transition already placed the camera; the caller **must not fit again**: another fit is
     *  one extra jump at the end. */
    after: (cameraPlaced: boolean) => void,
    returnView: Viewport | null,
  ) => {
    const spec = resolveSpec(animateRef.current);
    const delta = pendingRef.current;
    const pastDelta = pendingPastRef.current;
    pendingRef.current = null;
    pendingPastRef.current = null;
    cancelFrames();
    cancelFly();

    /**
     * Tuck away the leaving half of this switch: nodes and edges together, **selected by class**, the most precise (edge removals included).
     *
     * **Select by the mark set used this time.** In diff mode `gb-removed` means "this is a change",
     * something to look at; tucking it away would leave a hole in both columns. What leaves this time is `gb-step-removed`.
     * Picking the wrong set does not tuck away a few too few; it hides a whole field of what the user is looking at.
     *
     * **No switch does not mean touch nothing.** Changing the layout algorithm, pressing "Recompute" and dragging the fusion slider all
     * come here without a delta, and "leaving" only happens in a switch. Clearing the list would let the very next `applyView`
     * `removeStyle('display')` put the half tucked away by the previous switch back on stage: **press
     * "Recompute" and deleted nodes come back to life.**
     */
    const collectLeft = () => {
      if (!delta && !pastDelta) return;
      leftRef.current = goneIn(cy, marksRef.current);
      leftPastRef.current = goneIn(mirrorRef.current, marksRef.current);
    };
    /* **What is tucked away is crossed off the "previous frame" ledger.** `dispRef` records what is on screen right now and where; the
     * leaving half drifts off and is hidden, and its last coordinates (drifted half a graph away) are nothing on screen.
     * Keeping them only shows up when it **comes back**: next time it enters as new, mounting seats it at the stale ledger
     * coordinates and planning treats it as an anchor "present in the previous frame", so its children grow from that point off the graph.
     * A step with only additions starts "arrive" almost at once, so for an instant the screen is full of long lines flung off the graph. */
    const forgetLeft = () => {
      for (const id of leftRef.current) delete dispRef.current[id];
    };

    /* ── Frame 0 has long been on the canvas ────────────────────────────────────────────
     *
     * The "presence" and "look" channels were in place the moment the union mounted (`armTransition`); this just keeps
     * playing. The path that skips mounting (changed layout algorithm, "Recompute": element set unchanged, so no instance
     * rebuild) fills it in now with the same function, so both paths give the same frame 0. */
    const armed = armedRef.current ?? armTransition(cy, !!delta);
    const { groups, skins: skinGroups } = armed;
    /* The mirror's frame 0. It is another instance with another delta, but **shares one timeline**: the one `sampleTransition`
     * in the frame function below feeds both sides. So "both sides change together" is not two animations
     * but one sample feeding two places.
     *
     * **Ask who the mirror is every frame; do not pin it when the scene starts.** The two instances mount asynchronously and
     * independently (each awaits an import), with no guaranteed order, and switching views or layout algorithms replaces the
     * mirror midway. Pinning it means a late mirror misses the whole scene: that is where "sometimes after many clicks the
     * animation is gone" came from. */
    let mirrorAt: { m: any; leaves: any; armed: ReturnType<typeof armMirror> } | null = null;
    const mirrorNow = () => {
      const m = mirrorRef.current;
      if (!m || m.destroyed()) return null;
      if (mirrorAt?.m !== m) mirrorAt = { m, leaves: m.nodes(':childless'), armed: armMirror(!!pastDelta) };
      return mirrorAt;
    };
    mirrorNow();
    /* A closure is not a style choice: in straight-line code TS would narrow `mirrorAt` to null all the way
     * (it is only assigned inside `mirrorNow`). */
    const disarmMirror = () => { mirrorAt?.armed?.disarm(); };

    const planOpts = {
      skins: armed.changes, spec: spec ?? undefined,
      // "Where does it grow from" asks about parent-child relations **on screen**: the virtual root is in the element table,
      // not in the model. The canvas holds the authoritative one, so hand it that.
      parentOf: (id: string) => builtRef.current.parentOf.get(id),
      // Who enters and leaves follows the marks on screen (the virtual root is not in the delta). No switch means no entries
      // or exits: the marks on the union are left over, and planning by them would replay the previous batch.
      presence: delta ? presenceOf(cy, marksRef.current) : undefined,
    };

    const framing = [cameraWidth(cy), cy.height(), !!diffRef.current, planeKey(viewRef.current)].join('|');
    const sameFraming = framingRef.current === framing;
    framingRef.current = framing;
    const tooBig = !!spec && Object.keys(union).length > MAX_ANIMATED_NODES;
    // If the page is in the background, land directly: rAF is suspended there, nobody watches, and the animation would stall midway.
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';

    // Empty delta = the data did not change, only the coordinates did ("Recompute" does this). That is still a real move and
    // should play too. It used to land directly here, making Recompute the only teleporting action of all, while it is the one
    // with the biggest moves.
    if (!spec || tooBig || hidden) {
      onTransitionRef.current?.({
        ...planTransition(delta, dispRef.current, union, planOpts).report,
        layoutMs: layoutMsRef.current, animated: false,
      });
      collectLeft();
      armed.disarm();
      disarmMirror();
      settleTo(cy, union, () => {
        if (returnView) cy.viewport(returnView);
        after(!!returnView);
      });
      forgetLeft();
      return;
    }

    /* **Take diff marks down before the scene, measure again and put them back after.**
     *
     * Glows hug **post-landing** geometry: compound sizes and edge control points change every frame of the tween and can
     * only be computed once cytoscape has laid things out. Left up, they would be pinned at the previous frame's position,
     * smeared together with the moving primitives.
     *
     * Coordinates are different: those can be computed every frame, so both columns move together as usual (see the frame function).
     * What comes down is "measured geometry", not "computed coordinates". */
    const dropMarks = () => { setDiffGeom(EMPTY_GEOM); setPastGeom(EMPTY_GEOM); };

    const t = planTransition(delta, dispRef.current, union, planOpts);
    const movingCamera = returnView && (Math.abs(returnView.zoom - cy.zoom()) > 1e-6
      || Math.hypot(returnView.pan.x - cy.pan().x, returnView.pan.y - cy.pan().y) > 0.5);
    const animated = t.worth || !!movingCamera;
    onTransitionRef.current?.({ ...t.report, layoutMs: layoutMsRef.current, animated });
    if (!animated) {
      collectLeft(); armed.disarm(); disarmMirror();
      // A translated copy also keeps a user-panned or zoomed view. Initial layout
      // and changes of pane size or view still need their own framing.
      settleTo(cy, union, () => after(sameFraming || !!returnView));
      forgetLeft();
      return;
    }
    if (diffRef.current) dropMarks();

    /* ── The camera rides **the same timeline** as the nodes ──────────────────────────────────
     * It used to wait for the nodes to finish before fitting, so the camera was a full beat late: nodes finished moving out of view
     * while people still saw the old framing. The camera must move with the content.
     *
     * Measuring the target framing: put nodes at their end, **exclude the leaving half first**, fit once, record
     * zoom/pan, then restore everything. Excluding the leavers is the key: the union's bounding box is a ring bigger than the
     * new version, and framing the union leaves a big empty area (the "shrinking into a corner" feeling).
     * Borrowing fitAll beats computing from bounding boxes: the visible set, 2.5D plates and padding all live there. */
    const v0 = readViewport(cy);
    const leftBefore = leftRef.current;
    applyPositions(cy, union, false);
    leftRef.current = leftBefore;        // past scenes' exits never return to this scene's framing
    fitAll(cy);
    const vU = readViewport(cy);                     // union framing: includes the half about to vanish
    leftRef.current = new Set([...leftBefore, ...t.leaving]);
    if (!returnView) fitAll(cy);
    const v1 = returnView ?? readViewport(cy);       // destination in the new layout
    leftRef.current = leftBefore;
    const startPositions = sampleTransition(t, 0).pos;
    applyPositions(cy, startPositions, false);
    const mirror = mirrorNow();
    if (mirror) applyPositions(mirror.m, startPositions, false);
    cy.viewport(v0);

    /* The camera moves the **framing box**, not the two numbers zoom/pan.
     *   ① zoom is multiplicative; linear interpolation runs visibly fast / slow midway, while the box half-width interpolated geometrically is even.
     *   ② pan is coupled with zoom; interpolating each separately makes the picture slide oddly while zooming.
     * Converted to "center + half-width", the center goes linear and the half-width geometric, independent of each other. */
    const W = cameraWidth(cy) || 1, H = cy.height() || 1;
    /* **When "open" does not happen there is no union framing to pass through.**
     *
     * The camera is the sum of two legs: `(rU−r0)·open + (r1−rU)·close`. Only when both finish is the sum `r1−r0`.
     * When a step only reskins, "open" is trimmed away entirely as an empty beat (no falling leaves, no moves, nothing to
     * open up and show), the first leg never applies, the camera stops at `r0+(r1−rU)` and the curtain's `viewport(v1)` yanks it
     * once more: another jump. Collapsing the waypoint to `r0` makes the sum of both legs always `r1−r0`. */
    const r0 = toRect(v0, W, H), r1 = toRect(v1, W, H);
    const rU = t.score.open.to > t.score.open.from ? toRect(vU, W, H) : r0;

    /** The one way out: finished, instance gone, page sent to the background, all land here. */
    const finish = () => {
      const tw = tweenRef.current;
      if (tw) { cancelAnimationFrame(tw.raf); clearTimeout(tw.safety); }
      tweenRef.current = null;
      if (cyRef.current !== cy || cy.destroyed()) { armedRef.current = null; return; }
      collectLeft();
      armed.disarm();
      disarmMirror();
      /* At the curtain, no coordinates for "things about to hide": they have drifted away while the union still records
       * their original positions, and writing those is a yank of hundreds of units. The next line sets display:none and they
       * cannot be drawn, but "the whole transition has no jump" should not rely on "nobody sees it anyway". */
      const settled: Positions = { ...union };
      for (const id of t.leaving) { const q = dispRef.current[id]; if (q) settled[id] = q; }
      // The camera already reached v1 during the scene; this only lands it exactly. **Nobody may fit again.**
      settleTo(cy, settled, () => { cy.viewport(v1); after(true); });
      forgetLeft();
    };

    /** The batch whose coordinates are written every frame. **Computed once outside the loop**: see the comment in the frame function. */
    const leaves = cy.nodes(':childless');
    /* The mirror moves along. "Unchanged things are the same pixel in both columns" is the whole value of two columns, **and it must
     * hold during animation too**: if only the right column moved, the columns would be out of step for the second of the tween,
     * exactly the second someone stares at. The cost is one more position write per frame (left nodes ≤ union), no re-measuring. */
    let present = false;
    /* **Beats this step does not have take no time.** `span` is what remains after trimming the empty start; the window is already
     * normalized back to [0,1], and here wall-clock time is scaled back by the same ratio, so the two scalings cancel: each beat
     * takes exactly as many milliseconds as in the full storyboard, the whole scene just ends earlier (a reskin-only / growth-only step ≈ 648 ms). */
    const span = spec.duration * t.score.span;
    const t0 = performance.now();
    const frame = (now: number) => {
      // A frame leaking in after the curtain is ignored: finish cleared tweenRef, and going on would read a fallback timer
      // that no longer exists. On the normal path cancelAnimationFrame stops it; this only keeps a timing accident from
      // becoming an exception.
      if (!tweenRef.current) return;
      if (cyRef.current !== cy || cy.destroyed()) { finish(); return; }
      // **Time only.** Curves belong to each track (the storyboard), so there is no longer "ease first, then compare
      // against times": that is exactly the trap that used to squash every time to the start.
      const raw = Math.min(1, (now - t0) / span);
      const { pos, fade, open, close } = sampleTransition(t, raw);
      // Written in place. `{...dispRef.current, ...pos}` rebuilds a table of thousands of keys every frame, pure garbage:
      // nobody holds the previous frame's snapshot.
      Object.assign(dispRef.current, pos);
      cy.batch(() => {
        // `leaves` is computed once outside the loop: the element set does not change during a transition (if it did, it is a new
        // instance and the two lines above finish at once). Inside the frame it would be 60 selector queries + 60 new collections per second.
        leaves.forEach((n: any) => { const q = pos[n.id()]; if (q) n.position(q); });
        // Four envelopes, four batch style calls per frame (rule ④). Writing per element is hundreds per frame.
        // Overshooting easing can leave [0,1] slightly, and cytoscape rejects out-of-range opacity (drops it all and warns).
        for (const n of FADE_NAMES) groups[n].style('opacity', clamp01(fade[n]));
        /* Everything "now" is driven by one number: as far as new things have appeared, the old skin has become the new one.
         * Those with no in-between (dashed→solid) drop the old value covering them on the frame this envelope leaves 0:
         * that is the start of the "arrive" beat, the only "now it begins" of the whole scene. */
        for (const g of skinGroups) g.eles.style(sampleSkinStyle(g.tween, fade.in));
        if (!present && fade.in > 0) {
          present = true;
          for (const g of skinGroups) if (g.stepProps) g.eles.removeStyle(g.stepProps);
        }
      });
      /* If the mirror changed, adopt the new one on the spot (and give it frame 0's base points); if there is none, skip it this frame. */
      const mir = mirrorNow();
      if (mir) {
        mir.m.batch(() => {
          mir.leaves.forEach((n: any) => { const q = pos[n.id()]; if (q) n.position(q); });
          // The same fade, so entries and exits on both sides fit exactly; one side never finishes fading before the other starts.
          if (mir.armed) for (const n of FADE_NAMES) mir.armed.groups[n].style('opacity', clamp01(fade[n]));
        });
      }
      // Open first, close after: first to the union framing (room to watch falling leaves / splits), then to the new framing
      // (dropping the empty space). The two legs add up, the same model as element motion.
      cy.viewport(toView({
        cx: r0.cx + (rU.cx - r0.cx) * open + (r1.cx - rU.cx) * close,
        cy: r0.cy + (rU.cy - r0.cy) * open + (r1.cy - rU.cy) * close,
        hw: r0.hw * Math.pow(rU.hw / r0.hw, open) * Math.pow(r1.hw / rU.hw, close),
      }, W, H));
      if (raw < 1) {
        tweenRef.current = { raf: requestAnimationFrame(frame), safety: tweenRef.current!.safety };
        return;
      }
      finish();
    };
    // **A fallback timer, not a fuse.** When the page goes to the background the browser suspends rAF entirely: the transition stops
    // midway, and the "curtain" is a step with side effects (tuck the past half away, write back dispRef, measure diff geometry).
    // setTimeout is only throttled in the background and still fires.
    tweenRef.current = {
      raf: requestAnimationFrame(frame),
      safety: setTimeout(finish, span + 250),
    };
  }, [applyPositions, applyView, settleTo, cancelFrames, cancelFly, armTransition, fitAll, visibleNodes]);

  useEffect(() => cancelFrames, [cancelFrames]);

  /* ── Layout: measure sizes → engine (instant on a cache hit) → pour coordinates → apply the view ─────────── */
  const requestLayout = useCallback(async (cy: any, force = false) => {
    const dims: Record<string, { w: number; h: number }> = {};
    if (!flow) {
      /* **Measure the graph itself, not its current look.** Node size is a look knob; if it went into sizes, the same data would
       * solve to different layouts at different slider positions. So swap to the 1× stylesheet, measure, restore; all synchronous,
       * with no frame showing "how it looked while measuring". On-screen text is on another layer and never comes in here. */
      const scaled = !diffRef.current && nodeScaleRef.current !== 1;
      if (scaled) cy.style(sheetFor(false, 1));
      /* The reskin channel is covering the old skin's width and height (frame 0 is the previous frame). Layout needs the **new skin's**
       * size; measuring the old one, the same data switched from different previous versions would solve differently. So remove before
       * measuring and put back after; all synchronous, no frame drawn at the new size. */
      const sizeProps = SKIN_SIZE_PROPS.join(' ');
      const worn: [any, Record<string, string>][] = [];
      for (const g of armedRef.current?.skins ?? []) {
        if (!SKIN_SIZE_PROPS.some((p) => g.props.split(' ').includes(p))) continue;
        g.eles.forEach((el: any) => {
          worn.push([el, Object.fromEntries(SKIN_SIZE_PROPS.map((p) => [p, el.style(p)]))]);
        });
      }
      // Sizes must be measured with everything visible: hidden nodes measure 0×0.
      // (cytoscape caches label sizes; one no-op display toggle forces a recompute.)
      const hiddenBeforeMeasure = cy.nodes().filter((n: any) => n.style('display') === 'none');
      cy.batch(() => {
        for (const [el] of worn) el.removeStyle(sizeProps);
        cy.nodes().style('display', 'none'); cy.nodes().removeStyle('display');
      });
      cy.nodes(':childless').forEach((n: any) => {
        const d = n.layoutDimensions({ nodeDimensionsIncludeLabels: true });
        // Bounding-box subtraction introduces position-dependent floating-point dust. Keep repeated measurements
        // of the same skin identical, without losing meaningful label size (1/64 of a graph unit).
        const size = { w: Math.round(d.w * 64) / 64, h: Math.round(d.h * 64) / 64 };
        dims[n.id()] = size;
        const old = dimsRef.current[n.id()];
        if (!old || old.w !== size.w || old.h !== size.h) framingRef.current = '';
      });
      dimsRef.current = dims;
      if (scaled) cy.style(sheetFor(false));
      if (worn.length) cy.batch(() => { for (const [el, v] of worn) el.style(v); });
      hiddenBeforeMeasure.style('display', 'none');
    }
    /* **Hide the past half again right after measuring.** The "show everything, then undo" above makes cytoscape recompute
     * label sizes (hidden nodes measure 0×0), at the cost of clearing all display values, which wipes the hiding done on mount.
     * It is restored here, before the first await: from the union mounting to the curtain, not a single frame of the right
     * column draws both versions. */
    if (diffRef.current) hideGhosts(cy);
    const run = ++runRef.current;
    // This run pays off the owed relayout (reading the latest props right now); if the debt was a "Relayout", only a forced run counts.
    if (owedLayoutRef.current && (force || !owedLayoutRef.current.force)) owedLayoutRef.current = null;
    const t0 = performance.now();
    setProg({ done: 0, total: 0 });
    const runnerPool = pool ?? inlinePool;

    /* Both sides' exits. They have no place in the new round of coordinates (they only existed in the previous version); restoring the
     * previous frame lets them fade out in place. Otherwise they drop to (0,0) and then fade, a line flung from the graph to the origin. */
    // Who exits asks only the marks on screen (see presenceOf): the virtual root, absent from the data, fades in place too.
    const leaving = pendingRef.current || pendingPastRef.current
      ? new Set([...goneIn(cy, marksRef.current), ...goneIn(mirrorRef.current, marksRef.current)])
      : new Set<string>();
    const common = {
      dims, layoutName: 'cose-bilkent' as const, pool: runnerPool,
      namespace: profile.id, owner: layoutOwner,
    };

    /** This version's own coordinates. Order as in the `layout` prop: full preset → local cache → solve (fresh / continue).
     *  Browse and compare's new side **use the same function**: same version, same source, so toggling compare moves no node on the new side.
     *  "Relayout" (force) skips saved coordinates and rebuilds the sector seed in the engine. */
    const ownLayout = async (els: CyElement[]): Promise<{ positions: Positions; source: LayoutInfo['source'] }> => {
      const ids = placedIdsOf(els);
      const preset = presetRef.current;
      if (!force && preset && ids.length && ids.every((id) => preset[id])) {
        const positions: Positions = {};
        for (const id of ids) positions[id] = { x: preset[id].x, y: preset[id].y };
        return { positions, source: 'preset' };
      }
      /* Data changes can continue from current flat coordinates. Re-layout rebuilds sectors from the graph,
       * not from the previous force result; numbered siblings keep their sectors but resample their angular offsets. */
      let known: Positions | undefined;
      if (!force && layoutModeRef.current === 'continue') {
        const all = { ...preset, ...(rawFlowRef.current ? {} : rawRef.current) };
        known = {};
        for (const id of ids) if (all[id]) known[id] = all[id];
        if (!Object.keys(known).length) known = undefined;
      }
      /* continue = **every node recomputed**, just starting from existing coordinates instead of random: force solves with a seed,
       * the result hugs the previous version, surviving nodes move a little, but new parent-child relations can still pull them
       * together. It used to be "pin known nodes, only place new ones": when one step added a batch of group containers and
       * reparented old nodes, the pinned old coordinates fought the new structure, long lines everywhere. */
      const res = await computeLayout({
        ...common, elements: els, force, seed: known, variant: layoutModeRef.current,
        onProgress: (done, total) => { if (runRef.current === run) setProg({ done, total }); },
      });
      return {
        positions: { ...res.positions },
        source: res.source !== 'solved' ? 'cache' : force ? 'relayout' : known ? 'continue' : 'fresh',
      };
    };

    try {
      /* ── diff: **the union is never solved** ──────────────────────────────────────────
       *
       * Solve each version once, then shift the "only in old" parts over as a block next to their surviving anchors
       * (`diffPositions`). Freely solving the union was the old path; it treats "two times" as "one bigger graph":
       * AB→CD lays out as four tiles side by side, and **the surviving part gets relaid out too**:
       * CD's coordinates in the union have nothing to do with what you see when browsing CD.
       *
       * The new side's layout input is **byte-identical** to browsing that version (`shapeHash` only reads structure, and
       * `unionSides` changes nothing), and the source is the same (`ownLayout`: preset → cache → layoutMode),
       * so it gets the same coordinates: **toggling compare moves no node on the new side.** This side used to ignore the
       * preset and layoutMode, so it jumped when turned on and jumped back when turned off.
       *
       * **Not in parallel**: `current` in the engine is a singleton, two solves at once would each consider the other "superseded". Old
       * first, new second, so the memo left in memory is the new version's, and leaving diff for browse hits it at once. */
      const dl = diffRef.current;
      let positions: Positions;
      let layerOf: Map<string, string>;
      /** Where browse mode's coordinates came from (reported to onLayout); diff does not report, left empty. */
      let layoutSource: LayoutInfo['source'] | null = null;
      const flowAfter = flow && placeFlow(cy, flow);
      if (dl) {
        const sides = diffSidesRef.current ?? unionSides(dl);
        const bEls = buildForView(sides.before);
        const aEls = flowVersion ?? buildElements(sides.after, profile);
        const rb = flowBefore ?? await computeLayout({ ...common, elements: bEls.elements });
        if (runRef.current !== run || cyRef.current !== cy) return;
        // The new side uses exactly the same source as browsing this version (preset / cache / layoutMode), see `ownLayout`.
        const ra = flowAfter ?? await ownLayout(aEls.elements);
        if (runRef.current !== run || cyRef.current !== cy) return;
        /* Each fusion step is a **local relaxation**, not another force run.
         *
         * The force path was tried and measured not to work (numbers and reasoning are at the top of layout/relax.ts):
         * cose-bilkent with `numIter < 400` throws asynchronously inside its own tick, `layoutstop`
         * never arrives and the canvas hangs on "Preparing layout"; fcose does not throw, but `numIter` is not a step size at all
         * (1 and 1200 move the same); and even with a seed one solve moves shared nodes by a median of 586,
         * coordinates that snap then pushes back, so the unique ones land relative to a skeleton that teleported.
         *
         * And what "compute again" was meant to solve is not rearranging but **a shift without collision checks lands on top of
         * others**. That is a local problem, a local operator is enough, and it naturally takes the "iterate a few steps" knob. */
        const solve: DiffSolve = async (side, seed, iterations, fixed) => {
          const els = side === 'before' ? bEls : aEls;
          const ids = els.elements.filter((el) => !el.data.source).map((el) => el.data.id as string);
          const geometry = side === 'before' ? flowBefore : flowAfter;
          const nodes = relaxNodes(ids, dims, fixed);
          if (geometry) for (const n of nodes) {
            const box = geometry.ink.get(n.id);
            if (box) { n.w = box.x2 - box.x1; n.h = box.y2 - box.y1; }
          }
          return relaxOverlaps(seed, nodes, iterations);
        };
        /* **In a single column rounds are always 0.** Fusion assumes "only in old" and "only in new" never share a frame,
         * which is why they may occupy the same area; in a single column both are drawn, the assumption fails, and fusion would
         * only overlap them. */
        const spec = {
          ...diffLayoutRef.current,
          rounds: diffLayoutRef.current?.rounds ?? 1,
        };
        const fused = await solveDiffLayout(sides, { before: rb.positions, after: ra.positions }, solve, spec);
        if (runRef.current !== run || cyRef.current !== cy) return;
        /* Both columns' coordinates merged into one set and poured in: the shared part is byte-identical in both, so merging is safe.
         * Both instances get **the same** coordinates; the only difference between columns is "who is visible". So framing has one
         * basis too (the union), and the columns line up. */
        positions = { ...fused.past, ...fused.now };
        if (flowAfter && flowBefore) {
          const box: Bounds = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
          includeFlowAt(box, flowBefore, fused.past);
          includeFlowAt(box, flowAfter, fused.now);
          if (Number.isFinite(box.x1)) flowAfter.bounds = box;
        }
        layerOf = new Map([...bEls.layerOf, ...aEls.layerOf]);
        onDiffLayoutRef.current?.({ steps: fused.steps, layoutMs: Math.round(performance.now() - t0) });
      } else if (flowAfter) {
        positions = flowAfter.positions;
        layerOf = built.layerOf;
      } else {
        /* **Layout solves "the new version itself", not the union.**
         *
         * The union is for animation (it only plays with both versions present), but it should not decide coordinates:
         *   ① the leavers only fade out and should not take space; otherwise the end is "the union's arrangement with dozens of holes",
         *      not the new version's equilibrium, and the next switch would immediately pull together again.
         *   ② worse, **the element sets do not match**: the union often has 2+ top-level nodes, so a virtual root is
         *      synthesized; the new version alone has one top level and no root. One node apart, the layout input hash
         *      differs, "the same input is solved once" never hits, and every switch solves again; a new solve always
         *      differs from the last (force has no reproducible fixed point), so the graph moves a lot even when the data
         *      did not change.
         *
         * So elements are built fresh from the new version's model instead of subtracting from the union. Subtraction cannot
         * produce an equivalent; only the same source guarantees the next run gets the same input.
         *
         * The test is **whether what is drawn is the union**, not "is a transition running": after a scene `renderModel`
         * stays on that union (leavers are just display:none), so pressing "Recompute" or switching the layout algorithm
         * right after used to throw those dozens of invisible ghosts into the force layout. */
        const forLayout = renderModel === model
          ? built.elements
          : buildElements(model, profile).elements;
        const own = await ownLayout(forLayout);
        positions = own.positions;
        layoutSource = own.source;
        layerOf = built.layerOf;
      }
      if (runRef.current !== run || cyRef.current !== cy) return;
      layoutMsRef.current = Math.round(performance.now() - t0);
      if (layoutSource && onLayoutRef.current) {
        // The synthetic virtual root belongs to the library and stays out of what the host stores.
        const { [VIRTUAL_ROOT]: _root, ...own } = positions;
        reportedRef.current = own;
        onLayoutRef.current(own, { source: layoutSource, ms: layoutMsRef.current });
      }
      /* A node's coordinates, three levels of priority, earlier is more authoritative:
       *   ① this round's solve: it is still present, the solve decides
       *   ② the previous frame: it leaves this time and fades in place
       *   ③ sit nearby: neither has it (the synthetic virtual root exists only in the union)
       *
       * ② **fills, never overrides**. One id can be both an exit on the left and a live node on the right: after switching the
       * reference, the old reference's unique nodes hit this rule in bulk (107 in one measured run). Overriding would pin most of
       * the right column to the previous round's coordinates, and since they are not in `t.leaving`, from==to,
       * and they would not move at all.
       *
       * ③ comes **after** ②. The other way round, leavers would first get a "sit nearby" spot near the centroid,
       * and ②'s fill would never get its turn: fading in place would become teleporting to the centroid and then fading. */
      const stay = [...leaving].filter((id) => !positions[id] && dispRef.current[id]);
      // The retained union also contains exits from past scenes. They are neither layout nodes nor arrivals.
      // Current exits keep their previous screen coordinates below, without expanding the flat layer bounds.
      seatOrphans(positions, built, new Set([...leftRef.current, ...leaving]));
      /* What the solve gives is flat; it is raised by the current view (one layer / all) to the right fraction before going to the
       * transition. ②'s fill comes after this: the previous frame already is screen coordinates and must not be projected again. */
      forgetInspectionViews();
      rawRef.current = positions;
      rawFlowRef.current = !!flow;
      layerOfRef.current = layerOf;
      const t = viewRef.current.planes ? 1 : 0;
      const placed = t ? projectAt(positions, t) : { positions: { ...positions }, plates: [] };
      if (t && viewRef.current.layers) placed.positions = { ...positions, ...placed.positions };
      // Register after projection, before mixing exits into the target. Shift the
      // old world and counter-shift its camera atomically: frame zero stays at the
      // same screen pixels and every endpoint (including plates and diff) stays canonical.
      const previous = dispRef.current;
      const before: Positions = Object.create(null), after: Positions = Object.create(null);
      for (const id of visibleFrameRef.current) if (previous[id]) before[id] = previous[id];
      const target = diffSidesRef.current?.after ?? model;
      for (const id of frameIds(visibleNodes(cy))) {
        if (target.index.has(id) && placed.positions[id]) after[id] = placed.positions[id];
      }
      const shift = frameTranslation(before, after);
      if (shift.x || shift.y) {
        for (const [id, p] of Object.entries(previous)) previous[id] = { x: p.x + shift.x, y: p.y + shift.y };
        cy.panBy({ x: -shift.x * cy.zoom(), y: -shift.y * cy.zoom() });
      }
      for (const id of stay) placed.positions[id] = dispRef.current[id];
      planeTRef.current = t;
      projectedViewRef.current = viewRef.current;
      layerAlphaRef.current = new Map();
      baseRef.current = placed.positions;
      showPlates(litPlates(placed.plates, shownIn(viewRef.current)), t);
      setProg(null);
      const bookmark = !scope.active && props.restoreCamera.current;
      const anchor = bookmark && after[bookmark.id];
      const returnView = anchor && bookmark ? { zoom: bookmark.zoom, pan: {
        x: cameraWidth(cy) / 2 + bookmark.dx - anchor.x * bookmark.zoom,
        y: cy.height() / 2 + bookmark.dy - anchor.y * bookmark.zoom,
      } } : null;
      if (bookmark) props.restoreCamera.current = null;
      playTransition(cy, placed.positions, (cameraPlaced) => {
        // Curtain, gate opens. The queued one plays now (the prop did not change, so pull the trigger ourselves).
        markBusy(false);
        if (missedRef.current) setResume((v) => v + 1);
        if (cyRef.current !== cy) return;
        // On the path that played, the camera is already at v1, so **no fit here**: another fit is one extra jump
        // after the curtain. Only the path that did not play (landing directly) sets the camera here.
        applyView({ fit: !cameraPlaced });
        const destination = props.destination.current;
        if (destination && !scope.active) {
          props.destination.current = null;
          setTrail([{ item: destination, returnView: readViewport(cy) }]);
          flyToRef.current(destination);
        }
        sightRef.current = planeKey(viewRef.current);
        if (plateAlphaRef.current > 0 || diffRef.current) setViewport(readViewport(cy));
        syncMirror();
        // A relayout was owed during the scene: pay it now (a data switch takes priority, it relays out by itself). A layer switch rides along.
        if (!missedRef.current && owedLayoutRef.current) { flushOwedRef.current?.(); return; }
        // The view changed (one layer / all) during the scene: play that part now.
        if (planeKey(projectedViewRef.current) !== planeKey(viewRef.current)) playPlanesRef.current?.(cy);
        // After the show, re-verdict labels once and fade to the new verdict. If the camera did not move there is no viewport event, so call it ourselves.
        scheduleReadability(cy);
        const want = pendingPickRef.current;
        if (want) { pendingPickRef.current = null; pickRef.current(want); }
      }, returnView);
    } catch (err) {
      // A crashed layout must still open the gate, or this canvas never accepts new data again.
      pendingRef.current = null;
      markBusy(false);
      // Data that arrived during the failed run is still owed a scene.
      if (missedRef.current) setResume((v) => v + 1);
      // **Do not swallow it.** Last time it was swallowed the canvas stopped on "Preparing layout" with no clue on screen
      // that anything happened: not crashed but stuck, which is much harder to debug than a crash.
      console.error('[glassbrain] layout failed', err);
    } finally {
      /* The overlay is removed by **this** run, including the paths that return early. Without this line, any early-exit
       * path would leave the canvas on "Preparing layout" forever. Not removed when superseded by a newer run:
       * that overlay belongs to it now. */
      if (runRef.current === run) setProg(null);
    }
  }, [built, buildForView, flow, flowBefore, flowVersion, pool, profile, model, scope.active, applyView, playTransition, markBusy, sheetFor, scheduleReadability, projectAt, showPlates, frameIds, visibleNodes, forgetInspectionViews]);

  /* ── Layers: raise, flatten, switch layer ─────────────────────────────────────────
   *
   * Three things follow the same moment:
   *   position  from the displayed coordinates to the newly projected stack
   *   presence  the incoming layer brightens 0 → 1, the outgoing one dims 1 → 0 (an edge takes the darker of its ends)
   *   camera    the framing box from now to the end (end = visible set under the new view + plates)
   * Plate opacity is t. Switching again midway continues from the current t and brightness, never backwards. */
  const playPlanes = useCallback((cy: any) => {
    forgetInspectionViews();
    if (planeTweenRef.current != null) { cancelAnimationFrame(planeTweenRef.current); planeTweenRef.current = null; }
    cancelFly();
    const v = viewRef.current;
    const previous = projectedViewRef.current;
    projectedViewRef.current = v;
    sightRef.current = planeKey(v);
    const raw = rawRef.current;
    const t0 = planeTRef.current, t1 = v.planes ? 1 : 0;
    const before = previous?.layers ? new Set(previous.layers) : null;
    const after = v.layers?.length ? new Set(v.layers) : null;
    const end = projectAt(raw, t1, t1 ? v.layers : previous?.layers ?? null);
    if (!t1) end.positions = raw;
    const layers = profileRef.current.layers.map((l) => l.id);
    const a0 = new Map(layers.map((l) => [l, layerAlphaRef.current.get(l) ?? (!before || before.has(l) ? 1 : 0)]));
    const a1 = new Map(layers.map((l) => [l, !after || after.has(l) ? 1 : 0]));
    const endPlates = t1 ? end.plates : [];
    const insts = [cy, mirrorRef.current].filter((x) => x && !x.destroyed());

    /* The incoming layer goes on stage first (display), brightness from 0. Without that its bounding box cannot be measured
     * and framing would not include it. The outgoing layer stays on stage to fade; applyView tucks it away at the curtain. */
    const { visible } = resolvedRef.current;
    const left = leftRef.current;
    const layerOf = (n: any) => n.data('layer') as string;
    const groups = insts.map((inst) => {
      const nodes = new Map<string, any[]>(), edges = new Map<string, any[]>();
      inst.batch(() => {
        inst.nodes().forEach((n: any) => {
          const l = layerOf(n);
          if (a0.get(l) === a1.get(l)) return;
          (nodes.get(l) ?? nodes.set(l, []).get(l)!).push(n);
          if (a1.get(l) && visible.has(n.id()) && !left.has(n.id())) n.style({ display: 'element', opacity: a0.get(l) });
          else n.style('opacity', a0.get(l));
        });
        inst.edges().forEach((e: any) => {
          const ls = layerOf(e.source()), lt = layerOf(e.target());
          if (a0.get(ls) === a1.get(ls) && a0.get(lt) === a1.get(lt)) return;
          const k = `${ls}\n${lt}`;
          (edges.get(k) ?? edges.set(k, []).get(k)!).push(e);
        });
      });
      return {
        inst,
        nodes: [...nodes].map(([l, arr]) => [l, inst.collection(arr)] as const),
        edges: [...edges].map(([k, arr]) => [k.split('\n'), inst.collection(arr)] as const),
        leaves: inst.nodes(':childless'),
      };
    });
    const alphaAt = (k: number) => new Map(layers.map((l) => [l, Math.min(1, Math.max(0, a0.get(l)! + (a1.get(l)! - a0.get(l)!) * k))]));
    const paintAlpha = (al: Map<string, number>) => {
      for (const g of groups) g.inst.batch(() => {
        for (const [l, c] of g.nodes) c.style('opacity', al.get(l));
        for (const [[ls, lt], c] of g.edges) c.style('opacity', Math.min(al.get(ls) ?? 1, al.get(lt) ?? 1));
      });
    };
    const place = (pos: Positions) => {
      for (const g of groups) g.inst.batch(() => g.leaves.forEach((n: any) => { const q = pos[n.id()]; if (q) n.position(q); }));
      Object.assign(dispRef.current, pos);
    };

    const finish = () => {
      planeTweenRef.current = null;
      if (cyRef.current !== cy || cy.destroyed()) return;
      planeTRef.current = t1;
      layerAlphaRef.current = new Map();
      place(end.positions);
      baseRef.current = { ...baseRef.current, ...end.positions };
      for (const g of groups) {
        if (g.inst.destroyed()) continue;
        g.inst.batch(() => {
          for (const [, c] of g.nodes) c.removeStyle('opacity');
          for (const [, c] of g.edges) c.removeStyle('opacity');
        });
      }
      showPlates(endPlates, t1);
    };

    // Land directly when animation is disabled or the page is in the background.
    const spec = resolveSpec(animateRef.current);
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (!spec || hidden || !Object.keys(raw).length) {
      finish();
      applyView();
      syncMirror();
      scheduleReadability(cy);
      return;
    }

    // End framing: place at the end, measure once, put back as it was. Same frame, never seen on screen.
    const W = cameraWidth(cy) || 1, H = cy.height() || 1;
    const v0 = readViewport(cy);
    const from = { ...dispRef.current };
    const platesBefore = platesRef.current;
    const startPlates = t0 === 0 && t1 ? projectAt(raw, 0).plates : platesBefore;
    const starts = new Map(startPlates.map(p => [p.layer, p]));
    const ends = new Map(end.plates.map(p => [p.layer, p]));
    const platePairs = [...new Set([...starts.keys(), ...ends.keys()])].map(id => {
      const a = starts.get(id), b = ends.get(id);
      return [a ?? b!, b ?? a!] as const;
    });
    cy.batch(() => groups[0].leaves.forEach((n: any) => { const q = end.positions[n.id()]; if (q) n.position(q); }));
    platesRef.current = endPlates;
    fitAll(cy);
    const v1 = readViewport(cy);
    platesRef.current = platesBefore;
    cy.batch(() => groups[0].leaves.forEach((n: any) => { const q = from[n.id()]; if (q) n.position(q); }));
    cy.viewport(v0);
    const r0 = toRect(v0, W, H), r1 = toRect(v1, W, H);

    const start = performance.now();
    const frame = (now: number) => {
      planeTweenRef.current = null;
      if (cyRef.current !== cy || cy.destroyed()) return;
      const k = Math.min(1, (now - start) / PLANE_MS);
      const e = easeInOut(k);
      const t = t0 + (t1 - t0) * e;
      const mix = (a: number, b: number) => a + (b - a) * e;
      const pair = (a: [number, number], b: [number, number]): [number, number] => [mix(a[0], b[0]), mix(a[1], b[1])];
      const positions: Positions = Object.create(null);
      for (const [id, dest] of Object.entries(end.positions)) {
        const start = from[id] ?? dest;
        positions[id] = { x: mix(start.x, dest.x), y: mix(start.y, dest.y) };
      }
      place(positions);
      planeTRef.current = t;
      const al = alphaAt(e);
      layerAlphaRef.current = al;
      paintAlpha(al);
      const plates = platePairs.map(([a, b]) => ({
        ...b, points: b.points.map((p, i) => pair(a.points[i], p)), anchor: pair(a.anchor, b.anchor),
      }));
      showPlates(litPlates(plates, (l) => al.get(l) ?? 1), t);
      cy.viewport(toView(lerpRect(r0, r1, e), cameraWidth(cy) || W, cy.height() || H));
      if (k < 1) { planeTweenRef.current = requestAnimationFrame(frame); return; }
      finish();
      applyView({ fit: false });
      cy.viewport(v1);
      syncMirror();
      scheduleReadability(cy);
    };
    planeTweenRef.current = requestAnimationFrame(frame);
  }, [projectAt, showPlates, fitAll, applyView, syncMirror, scheduleReadability, cancelFly, forgetInspectionViews]);
  playPlanesRef.current = playPlanes;

  /** Frame the inspected object in the exposed part of its own pane. Both diff panes share the resulting viewport. */
  const flyTo = useCallback((item: InspectTarget, preview = false) => {
    cancelFly();
    const cy = item.past && mirrorRef.current ? mirrorRef.current : cyRef.current;
    if (!cy || cy.destroyed()) return;
    const startFlight = () => {
      flyRef.current = null;
      if (cy.destroyed()) return;
      const stage = stageRef.current;
      const drawer = stage?.nextElementSibling;
      // Measure after the opening animation: the side panel changes the pane width,
      // while the bottom sheet covers part of a canvas whose size never changes.
      if (busyRef.current || planeTweenRef.current != null || drawer?.getAnimations().some(a => a.playState === 'running')) {
        flyRef.current = requestAnimationFrame(startFlight);
        return;
      }
      const el = inspectionElement(cy, item);
      if (!el.length || !el.visible()) return;
      const W = cameraWidth(cy), H = cy.height();
      const pane = cy.container().getBoundingClientRect();
      const top = Math.max(0, (stage?.querySelector('.gb-bar')?.getBoundingClientRect().bottom ?? pane.top) - pane.top);
      const bottom = drawer && getComputedStyle(drawer).position === 'absolute'
        ? Math.min(H, drawer.getBoundingClientRect().top - pane.top) : H;
      if (W <= 0 || bottom <= top) return;
      const node = el.isNode();
      const shown = (n: any) => n.visible() && n.id() !== VIRTUAL_ROOT &&
        (diffRef.current || !painterRef.current?.hidden(n.id()));
      const nodes = !node ? el.connectedNodes() : preview ? el :
        el.connectedEdges('.contains').filter((e: any) => e.visible()).connectedNodes().filter(shown).union(el);
      const bb = { ...nodes.boundingBox({ includeLabels: false, includeOverlays: false, includeUnderlays: false }) };
      const frame = node && !preview && cy.scratch('_gbFrameBounds')?.(el.id());
      if (frame) include(bb, frame);
      const goal = inspectionViewport(readViewport(cy), bb, W, top, bottom, cy.minZoom(), cy.maxZoom(),
        preview ? 'preview' : node ? 'node' : 'edge');
      if (goal) flyViewport(cy, goal);
    };
    flyRef.current = requestAnimationFrame(startFlight);
  }, [cancelFly, flyViewport]);

  const flyToRef = useRef(flyTo); flyToRef.current = flyTo;

  /* ── Instance lifecycle: rebuild only when the element set really changed ─────────────────────────── */
  useEffect(() => {
    // The compare solver needs both independently measured versions before seating either pane.
    if (!containerRef.current || (diff && flow && !flowBefore)) return;
    let cy: any = null;
    let ro: ResizeObserver | null = null;
    let detach: (() => void) | null = null;
    let cancelled = false;
    (async () => {
      const { default: cytoscape } = await import('cytoscape');
      if (cancelled || !containerRef.current) return;
      cy = cytoscape({
        container: containerRef.current,
        elements: built.elements,
        style: sheetFor(!!diffRef.current),
        // The real layout runs in requestLayout below (sizes first); preset only keeps this frame from flying around.
        layout: { name: 'preset' },
        // We take over the wheel ourselves (see below), so cytoscape's default "wheel = zoom" is off.
        userZoomingEnabled: false, minZoom: rawView.flow ? 1e-8 : 0.02, maxZoom: 4,
      });

      // A changed element set is a new instance: every node in it piles at (0,0) and the camera resets to
      // zoom=1/pan=0. Until requestLayout finishes the picture is empty: a flash on every data update,
      // nobody sees "what the previous version looked like", and there is nothing to animate from.
      //
      // So the rebuild must be **invisible**: coordinates laid back from the previous frame, viewport carried over, and the two
      // channels that need no coordinates (presence, look) get their base points right here. The union contains every element
      // of the previous version, so coordinates are complete; after this block the picture is the last frame before the switch, and a slow layout only lingers longer.
      const prevView = prevViewportRef.current;
      const restoringCamera = !scope.active && !!props.restoreCamera.current;
      if (prevView) cy.viewport(prevView);
      seatFromLastFrame(cy, dispRef.current, (q) => built.parentOf.get(q));
      /* **Frame 0 in place.** Positions are already laid back from the previous frame; the "presence" and "look" channels are
       * completed here (their base points need no coordinates). Up to this line the picture equals the last frame before the switch;
       * however long layout takes does not matter, it just lingers on the previous frame. */
      armedRef.current = null;       // the previous one belonged to the previous instance and went with it
      if (pendingRef.current && resolveSpec(animateRef.current)) armTransition(cy);
      /* Painter: in browse mode nodes and edges are drawn by paint.ts (cytoscape still owns data, style, layout and transitions).
       * Same switch as the text layer: when we draw text we draw nodes and edges too; in diff columns or with the readability field
       * off everything is cytoscape as is. Asked every frame, so flipping the switch takes effect without rebuilding. */
      const layers = flow ? installFlowFrames(cy, flowTree(built.elements), () => themeRef.current.canvas,
        id => painterRef.current?.dimOf(id) ?? 1) : undefined;
      painterRef.current = installPainter(cy, {
        layers,
        active: () => !diffRef.current,
        theme: () => themeRef.current,
        semanticOpacity: () => semanticOpacityRef.current,
        nodeScale: () => nodeScaleRef.current,
      });
      // Hidden kinds apply right away: waiting for applyView would draw them through the whole layout + transition.
      if (!diffRef.current) {
        painterRef.current.mute(viewRef.current.hiddenNodeKinds ?? [], viewRef.current.hiddenEdgeKinds ?? []);
      }
      // Third channel: labels drawn from the ledger. The text layer survives rebuilds and so does the ledger, so this frame's text is
      // the previous frame's; after that each cytoscape redraw redraws the text (nodes move, text sticks to them).
      drawLabels(cy);
      cy.on('render', () => drawLabels(cy));
      cy.on('resize', () => scheduleReadability(cy));

      // Cytoscape debounces bitmap resizing. Only the camera needs the live exposed width while dragging.
      let lastW = 0, lastH = 0;
      const refit = () => {
        const el = containerRef.current;
        if (!el) return;
        const w = cameraWidth(cy), h = el.clientHeight;
        if (w === 0 || h === 0 || (w === lastW && h === lastH)) return;
        const first = lastW === 0;
        lastW = w; lastH = h;
        if (first) {
          // A rebuilt instance already inherited its camera. The pending layout
          // owns the next fit once it has real coordinates.
          if (!prevView && !restoringCamera && !busyRef.current) {
            cy.resize(); // The container may have been hidden at mount.
            fitAll(cy);
          }
          return;
        }
        const sel = cy.nodes(':selected').filter((n: any) => n.visible());
        if (!sel.length) return;
        const x = sel[0].renderedPosition().x, margin = 72;
        if (x > w - margin) cy.panBy({ x: w - margin - x, y: 0 });
      };
      ro = new ResizeObserver(refit);
      ro.observe(containerRef.current);
      if (stageRef.current) ro.observe(stageRef.current);

      // Select / deselect: the forced-label set changed, re-verdict.
      installSelectionHalo(cy, () => themeRef.current.selected, () => !diffRef.current);
      cy.on('select unselect', 'node', () => scheduleReadability(cy));
      /* The synthetic virtual root (called Overview by default) is not data and has no details. It used to be selectable: a
       * selection ring appeared but the inspector did not open, which looked broken. Now it is not selectable; clicking it is clicking empty space. */
      cy.$id(VIRTUAL_ROOT).unselectify();
      detach = installGraphInput(cy, containerRef.current!, {
        interact: touchInteraction, cancelFly, select: selectEle,
        hover: (target) => highlight(cy, target, false),
        preview: (target) => highlight(cy, target, true),
      });
      cy.on('viewport', () => {
        // Layer plates and diff halos are "overlays drawn in graph coordinates"; if present they must follow (including while plates fade out).
        if (plateAlphaRef.current > 0 || diffRef.current) setViewport(readViewport(cy));
        // The mirror follows. `syncingRef` is the loop guard: the mirror syncs back too.
        const m = mirrorRef.current;
        if (m && !m.destroyed() && !syncingRef.current) {
          syncingRef.current = true;
          m.viewport(readViewport(cy));
          syncingRef.current = false;
        }
        // The label channel follows the viewport: zoom / pan / programmatic fit / the camera in a transition all come in through here;
        // scheduleReadability decides whether to re-verdict (not during a scene); on large graphs it waits until motion stops.
        touchInteraction();
        scheduleViewportReadability(cy);
      });

      cyRef.current = cy;
      // New data usually invalidates the selection. Edits are the exception: the edited node is the one in hand, the detail panel should not blink away.
      const keep = keepSelRef.current;
      keepSelRef.current = undefined;
      if (keep) syncSelection(cy, keep);
      else setTrail([]);
      setLiveCy(cy);
      onReady?.(cy);
      // A new instance's first layout counts as "playing" too: changes needing relayout that arrive meanwhile queue behind it instead of competing.
      markBusy(true);
      requestLayout(cy);
      armBreath(cy);
    })();
    return () => {
      cancelled = true;
      cancelFrames();
      if (cy && !cy.destroyed()) prevViewportRef.current = readViewport(cy);
      if (readabilityRafRef.current != null) { cancelAnimationFrame(readabilityRafRef.current); readabilityRafRef.current = null; }
      if (settleTimerRef.current != null) { clearTimeout(settleTimerRef.current); settleTimerRef.current = null; }
      if (breathTimerRef.current != null) { clearTimeout(breathTimerRef.current); breathTimerRef.current = null; }
      cancelHoverTimer();
      if (planeTweenRef.current != null) { cancelAnimationFrame(planeTweenRef.current); planeTweenRef.current = null; }
      cancelFly();
      painterRef.current?.dispose(); painterRef.current = null;
      ro?.disconnect(); detach?.(); cy?.destroy(); cyRef.current = null;
      spotlightLayer(null);
    };
    // Rebuild for changed elements or a new reference layout.
    // `!!diff` is a boolean: rebuild only when **entering or leaving diff mode** (the stylesheet gains or loses a layer);
    // a different delta does not count: then the model changed too, and built handles it.
  }, [built, profile, !!diff, flowBefore]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── The left column mirror ────────────────────────────────────────────────────────
   * Independent of the main instance's lifecycle because it can be toggled at any time without rebuilding the main one… but the stylesheet and
   * two separate effects also make "the mirror does nothing smart" visible in the code: it has no
   * requestLayout, no applyView, no armTransition. */
  useEffect(() => {
    if (!diff || !pastBuilt || !mirrorElRef.current) return;
    let m: any = null;
    let detach: (() => void) | null = null;
    let cancelled = false;
    (async () => {
      const { default: cytoscape } = await import('cytoscape');
      if (cancelled || !mirrorElRef.current) return;
      m = cytoscape({
        container: mirrorElRef.current,
        elements: pastBuilt.elements,
        style: sheetFor(true),
        layout: { name: 'preset' },
        userZoomingEnabled: false, minZoom: rawView.flow ? 1e-8 : 0.02, maxZoom: 4,
      });
      /* **Frame 0 coordinates.** Same reason as when the main instance mounts, and the left column needs it more: its ids get
       * renamed by matching, and none of the old names in `baseRef` match. */
      seatFromLastFrame(m, dispRef.current, (q) => pastBuilt.parentOf.get(q));
      mirrorRef.current = m;
      if (pastFlow) {
        setMeasuredPast(placeFlow(m, pastFlow));
        installFlowFrames(m, pastFlow, () => themeRef.current.canvas, () => 1);
      }
      installSelectionHalo(m, () => themeRef.current.selected);
      syncSelection(m, targetRef.current);
      // Clicking a node on the left takes the same path as on the right: there is one detail panel.
      m.$id(VIRTUAL_ROOT).unselectify();
      detach = installGraphInput(m, mirrorElRef.current, {
        interact: touchInteraction, cancelFly, select: selectEle,
        preview: (target) => highlight(m, target, true),
      });
      // Drag / zoom on the left and the right follows (the main instance's viewport event brings the overlay along).
      m.on('viewport', () => {
        const cy = cyRef.current;
        if (!cy || cy.destroyed() || syncingRef.current) return;
        syncingRef.current = true;
        cy.viewport(readViewport(m));
        syncingRef.current = false;
      });
      syncMirror();
      // Text: redrawn with its own column; judged once on mount.
      m.on('render', () => drawLabels(m));
      const cy = cyRef.current;
      if (cy && !cy.destroyed()) scheduleReadability(cy);
      /* **Frame 0 in place.** Same reason as when the main instance mounts: several frames pass between the union mounting and
       * layout finishing, and without base points the batch about to "grow" this time would **first be drawn in full with default
       * styles** and only then play: the audience sees "the new stuff is already here" and the growth afterwards is wasted.
       * The undo key is not kept here: `playTransition` arms again and gives it back. */
      if (pendingPastRef.current && resolveSpec(animateRef.current)) armMirror(true);
    })();
    return () => {
      cancelled = true;
      detach?.();
      if (m && !m.destroyed()) m.destroy();
      mirrorRef.current = null;
      if (pastFlow) setMeasuredPast(null);
      mirrorLabelsRef.current = new Map();
    };
  }, [pastBuilt, profile, !!diff, selectEle, syncMirror, armMirror, drawLabels, scheduleReadability]);

  // When the view changes, the mirror aligns once (coordinates / visibility / viewport may all have moved).
  useEffect(() => { syncMirror(); }, [resolved, syncMirror]);

  /* The view changed. Three cases, three paths, none rebuilds or relays out:
   *   · the view changed (one layer / all) → animate the layer projection (playPlanes). If a scene is playing, wait and play it at the curtain.
   *   · the visible set changed (focus, source) → toggle display, reframe.
   *   · only the search term changed → toggle highlights, **camera stays**: a camera jump per keystroke is unusable. */
  useEffect(() => {
    const cy = cyRef.current;
    const live = cy && !cy.destroyed() && Object.keys(rawRef.current).length > 0;
    if (live && !view.flow && planeKey(view) !== planeKey(projectedViewRef.current)) {
      if (!busyRef.current) playPlanes(cy);
      return;
    }
    const sight = planeKey(view);
    applyView({ fit: sight !== sightRef.current });
    sightRef.current = sight;
    if (cy && !cy.destroyed()) scheduleReadability(cy);
  }, [resolved, view.hiddenNodeKinds, view.hiddenEdgeKinds, applyView]); // eslint-disable-line react-hooks/exhaustive-deps
  /* ── Changes needing relayout: always queued while playing ──────────────────────────────────
   * layout / layoutMode / "Relayout" / fusion knobs all come through here. While playing, note "one relayout owed" (and whether
   * someone pressed "Relayout"), and pay it once at the curtain; any number of changes midway pay once, reading the latest props.
   * They used to each do their own thing: some were dropped while playing (clearing layout, nothing ever moved again), some did not wait and cut the playing scene off.
   * Data switches do not come here; they have their own mechanism (`missedRef`) and relayout by themselves. */
  const layoutNow = useCallback((force = false) => {
    const cy = cyRef.current;
    if (!cy) return;
    if (busyRef.current) { owedLayoutRef.current = { force: force || !!owedLayoutRef.current?.force }; return; }
    markBusy(true);
    requestLayout(cy, force);
  }, [requestLayout, markBusy]);
  flushOwedRef.current = () => {
    const owed = owedLayoutRef.current;
    owedLayoutRef.current = null;
    if (owed) layoutNow(owed.force);
  };
  /* "Relayout": discard cached coordinates and solve from the forest's sector seed. Not in diff (that has fusion knobs). */
  const relayout = useCallback(() => { if (!diffRef.current) layoutNow(true); }, [layoutNow]);
  /* `layout` / `layoutMode` changed: fetch coordinates again in order (preset → cache → solve) and animate as usual. They used to be
   * read only on the next data switch: setting layout to null got no reaction at all. Same in compare mode: the new side uses the same source. */
  const seenLayoutProps = useRef({ preset: presetLayout, mode: layoutMode });
  useEffect(() => {
    /* Changed or not is judged by **content** (see `samePositions`); the host passing back exactly what `onLayout` just reported is not a change:
     * that is what is on screen. */
    const seen = seenLayoutProps.current;
    seenLayoutProps.current = { preset: presetLayout, mode: layoutMode };
    if (seen.mode === layoutMode
      && (samePositions(seen.preset, presetLayout) || samePositions(reportedRef.current, presetLayout))) return;
    layoutNow();
  }, [presetLayout, layoutMode]); // eslint-disable-line react-hooks/exhaustive-deps
  /* Fusion knobs moved: recompute coordinates once. */
  const firstFuse = useRef(true);
  useEffect(() => {
    if (firstFuse.current) { firstFuse.current = false; return; }
    if (diffRef.current) layoutNow();
  }, [diffLayout?.rounds, diffLayout?.iterations, diffLayout?.snap]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSelectRef = useRef(onSelect); onSelectRef.current = onSelect;
  const firstSelect = useRef(true);
  // Only real changes: not the initial `null` on mount.
  useEffect(() => { if (firstSelect.current) { firstSelect.current = false; if (selected === null) return; } onSelectRef.current?.(selected); }, [selected]);

  const zoomBy = useCallback((dir: 1 | -1) => {
    const cy = cyRef.current, el = containerRef.current;
    if (!cy || !el) return;
    cancelFly();
    cy.animate({
      zoom: { level: cy.zoom() * (dir === 1 ? 1.4 : 1 / 1.4), renderedPosition: { x: cameraWidth(cy) / 2, y: el.clientHeight / 2 } },
      duration: 180, easing: 'ease-out-cubic',
    });
  }, [cancelFly]);
  const fit = useCallback(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cancelFly();
    // Fit to window flies too, no jump: measure the end and take the same path.
    const v0 = readViewport(cy);
    fitAll(cy);
    const v1 = readViewport(cy);
    cy.viewport(v0);
    flyViewport(cy, v1);
  }, [fitAll, cancelFly, flyViewport]);

  /* ── Search: the entries in the dropdown ──────────────────────────────────────────────
   * Hits are already ranked by similarity (`searchNodes`). The dropdown lists the first few, each with where it hangs (the nearest two
   * parent levels) and its color on the graph, which tells same-named ones apart. When other layers have hits too, a line at the
   * bottom says so, and one click switches to that layer. */
  const query = view.query?.trim() ?? '';
  const search = useMemo(() => {
    if (!query) return null;
    const idx = indexModel(model);
    const hits = [...resolved.hits].filter((id) => model.index.has(id));
    const results: SearchResult[] = hits.slice(0, SEARCH_LIST).map((id) => {
      const n = model.index.get(id)!;
      const path = idx.ancestorsOf(id).slice(0, 2).reverse()
        .map((a) => model.index.get(a)?.label).filter((x): x is string => !!x);
      return { id, label: n.label, path, kind: n.kind ? profile.kindLabels[n.kind] ?? n.kind : undefined };
    });
    const elsewhere: { layer: string; label: string; count: number }[] = [];
    if (layersHere.length > 1 && view.layers) {
      const here = new Set(view.layers ?? []);
      const count = new Map<string, number>();
      for (const id of searchNodes(model, query)) {
        const l = model.index.get(id)?.layer ?? profile.layers[0].id;
        if (!here.has(l)) count.set(l, (count.get(l) ?? 0) + 1);
      }
      for (const l of layersHere) if (count.get(l.id)) elsewhere.push({ layer: l.id, label: l.label, count: count.get(l.id)! });
    }
    return { results, total: hits.length, elsewhere };
  }, [query, resolved, model, profile, layersHere, view.planes, view.layers]);
  /** The color dot in the list: ask the canvas what color this node is right now (palette and reskins included). */
  const colorOf = useCallback((id: string, past = false): string | undefined => {
    for (const cy of past ? [mirrorRef.current, cyRef.current] : [cyRef.current, mirrorRef.current]) {
      if (!cy || cy.destroyed()) continue;
      const n = cy.$id(id);
      if (n.nonempty()) return n.style('background-color');
    }
  }, []);
  /** Arrow keys to preview: light it and its hop up like a hover, the camera flies there. null = close the preview. */
  const preview = useCallback((id: string | null) => {
    const cy = cyRef.current;
    if (!cy || cy.destroyed()) return;
    const n = id ? cy.$id(id) : null;
    applyHover(cy, n && n.nonempty() ? n : null);
    if (id) flyTo({ node: id }, true);
  }, [applyHover, flyTo]);
  /** Enter / click an entry: select it (ring + detail panel), fly there, close search. */
  const pick = useCallback((id: string) => {
    const cy = cyRef.current;
    if (!cy || cy.destroyed()) return;
    const n = cy.$id(id);
    if (n.empty()) return;
    applyHover(cy, null);
    selectEle(n, true);
    setView({ query: '' });
  }, [applyHover, selectEle, setView]);
  pickRef.current = pick;
  const navigate = useCallback((destination?: InspectTarget) => {
    const path = trailRef.current;
    const next = destination ?? path.at(-2)?.item;
    if (!next) return;
    if (scope.active && !hasTarget(next.past && diffSides ? diffSides.before : scope.local, next)) {
      scope.leaveFor(next);
      return;
    }
    const cy = cyRef.current;
    const stable = cy && !cy.destroyed() && !busyRef.current && planeTweenRef.current == null;
    if (destination) {
      const returnView = stable ? readViewport(cy) : undefined;
      setTrail([...path, { item: next, returnView }]);
      flyTo(next);
    } else {
      setTrail(path.slice(0, -1));
      const camera = path.at(-1)?.returnView;
      if (stable && camera) flyViewport(cy, camera);
      else flyTo(next);
    }
  }, [flyTo, flyViewport, scope, diffSides]);
  useEffect(() => {
    setEditing(e => e?.what === 'node' && e.id && !editingModel.index.has(e.id) ? null : e);
  }, [editingModel]);
  useEffect(() => { if (!editable) setEditing(null); }, [editable]);

  /** One op from the edit panel: validate, then hand to the host. */
  const submitEdit = useCallback((input: EditOp) => {
    // Filtering by a source: the new node goes into that source, or it would be filtered out and invisible right after creation.
    const only = scope.origins?.length === 1 ? scope.origins[0] : undefined;
    const op: EditOp = (input.op === 'addNode' || input.op === 'addEdge') && only && !input.origin ? { ...input, origin: only } : input;
    const err = checkEdit(editingModel, op) ?? props.validateEdit?.(op);
    if (err) return err;
    let path = trail;
    if (op.op === 'addNode' && !(editing?.what === 'node' && editing.id)) {
      pendingPickRef.current = op.id;
      path = [];
    } else if (op.op === 'removeNode') {
      path = [];
    } else if (op.op === 'updateEdge' || op.op === 'removeEdge') {
      path = trail.flatMap((visit): InspectionVisit[] => {
        const { item } = visit;
        if (!('edge' in item) || !sameEdge(item.edge, op.edge)) return [visit];
        if (op.op === 'removeEdge') return [];
        const { source, target, kind } = { ...op.edge, ...op.set };
        return [{ ...visit, item: { ...item, edge: { source, target, kind } } }];
      });
    }
    keepSelRef.current = path.at(-1)?.item;
    if (path !== trail) setTrail(path);
    onEditRef.current?.(op);
    return null;
  }, [editing, editingModel, trail, scope.origins, props.validateEdit]);
  const startAdd = useCallback((what: 'node' | 'edge') => {
    setEditing(what === 'node' ? { what, parent: selected?.id ?? scope.subtree ?? null } : { what, source: selected?.id });
  }, [selected, scope.subtree]);
  const editPanel = editing && (
    <EditPanel
      target={editing} model={editingModel} onSubmit={submitEdit} renderEditor={renderEditor} colorOf={colorOf}
      onCancel={() => setEditing(null)} kindLabels={profile.kindLabels}
    />
  );

  // Camera and label animation can re-render the canvas every frame. The document
  // (including host markdown) only needs rebuilding when its contents or look change.
  const details = useMemo(() => detailPanel && (currentSubject || oldSubject) ? (
    <ObjectDetails key={target && ('node' in target ? 'node:' + target.node : 'edge:' + edgeKey(target.edge))}
      before={oldSubject} after={currentSubject} delta={diff} spec={profile.detail} kindLabels={profile.kindLabels}
      onClose={closeDetails} onBack={trail.length > 1 ? () => navigate() : undefined}
      scope={scope}
      membership={scope.active && target && 'node' in target && diff ? (
        !currentSubject && scope.after.index.has(target.node) ? strings.leftScope :
        !oldSubject && fullPast?.index.has(target.node) ? strings.enteredScope : undefined) : undefined}
      onPick={navigate} renderText={renderText} colorOf={colorOf}
      onEdit={editable && currentSubject && target ? () => setEditing('node' in target
        ? { what: 'node', id: target.node } : { what: 'edge', edge: target.edge }) : undefined}
      markdownFor={side => ({
        resolveUrl: resolveUrl && side.originalNode ? u => resolveUrl(u, side.originalNode!) : undefined,
        onNodeLink: id => {
          const node = side === oldSubject ? diff?.resolved.get(id) ?? id : id;
          if (side.model.index.has(node)) navigate({ node, past: side === oldSubject });
        },
      })}
    />
  ) : null, [detailPanel, currentSubject, oldSubject, target, diff, profile, trail, navigate, closeDetails,
    renderText, colorOf, editable, resolveUrl, lookProfile, theme, liveCy, scope, strings, fullPast]);

  /* Keyboard: `/` or ⌘K to the search box, `+` `-` to zoom, `0` to fit. Only for **this** canvas: the pointer is over it or
   * focus is inside it. Otherwise the keys belong to the host (its own ⌘K palette, another canvas on the page). */
  useEffect(() => {
    if (bare) return;
    const onKey = (e: KeyboardEvent) => {
      const root = stageRef.current?.parentElement;
      const el = document.activeElement as HTMLElement | null;
      if (!root || !(root.contains(el) || root.matches(':hover'))) return;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (e.key === 'Escape' && !e.defaultPrevented && !typing && !editing && target && detailPanel &&
        !root.querySelector('[role="dialog"]')) {
        e.preventDefault();
        closeDetails();
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if ((mod && e.key.toLowerCase() === 'k') || (!typing && !mod && e.key === '/')) {
        if (!searchInputRef.current) return;
        e.preventDefault();
        searchInputRef.current.focus();
        searchInputRef.current.select();
        return;
      }
      if (typing || mod || e.altKey) return;
      if (e.key === '+' || e.key === '=') zoomBy(1);
      else if (e.key === '-' || e.key === '_') zoomBy(-1);
      else if (e.key === '0') fit();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bare, zoomBy, fit, closeDetails, detailPanel, editing, target]);

  const caption = note ?? (bare ? strings.stats(stats.nodes, stats.edges) : null);
  if (!scope.active && model.nodes.length === 0 && model.errors.length === 0) {
    return (
      <StringsContext.Provider value={strings}>
        <ZoomBoundary className={`gb-root ${className ?? ''}`} style={rootStyle}>
          <div className="gb-empty">
            <div>{emptyMessage ?? strings.empty}</div>
            {editable && !editing && <button className="gb-link" onClick={() => startAdd('node')}>{strings.addNode}</button>}
          </div>
          {editPanel}
        </ZoomBoundary>
      </StringsContext.Provider>
    );
  }

  const filtering = isFiltering(view);
  /* diff is two columns. 2.5D plates are not shown in two columns: one plate drawn twice carries no information and eats
     into columns that are already narrow. */
  const panes = !!diff;
  const platesOn = !panes && plates.length > 0 && plateAlpha > 0.01;
  return (
    <StringsContext.Provider value={strings}>
    <EdgeMarks.Provider value={edgeMarks}>
    <ZoomBoundary className={`gb-root ${className ?? ''}`} style={rootStyle}>
      <div className="gb-stage" ref={stageRef} style={{ background: theme.canvas }}>
        <div className="gb-scene">
          {/* Plates must render **before** the canvas: both are absolute inset:0, DOM order is stacking order,
              and after it they would cover the graph. Opacity follows how far the layers have risen. */}
          {platesOn && (
            <svg className="gb-planes" style={{ opacity: plateAlpha }}>
              <g transform={`translate(${viewport.pan.x},${viewport.pan.y}) scale(${viewport.zoom})`}>
                {plates.map((p) => {
                  const c = plateInk(p.color);
                  // Translucent, so where one floor overlaps another both still read; the hovered layer's plate deepens.
                  return (
                    <g key={p.layer} opacity={p.alpha}>
                      <polygon
                        data-gb-layer={p.layer} pointerEvents="visiblePainted" opacity={hotLayer && hotLayer !== p.layer ? 0.45 : 1}
                        points={p.points.map(([x, y]) => `${x},${y}`).join(' ')}
                        fill={c.ink} fillOpacity={hotLayer === p.layer ? 0.16 : 0.07}
                        stroke={c.stroke} strokeWidth={hotLayer === p.layer ? 3 : 2} vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  );
                })}
              </g>
            </svg>
          )}
          {/* Diff marks are drawn **under** the canvas and must come **before** it (both are absolute
              inset:0, DOM order is stacking order). The light shows from behind the primitives, so the diff covers not one pixel of
              the user's primitives. Reasons at the top of DiffOverlay.tsx. */}
          {/* **Both branches need a key.** Without one they are both same-level `div`s and React reuses the DOM node
              in place, changing only className, while that node is occupied by cytoscape as its container (it puts a
              canvas inside and writes its own inline styles on it). After reuse React puts two columns into the same node,
              fighting cytoscape for the same DOM, and **the whole stage goes blank**. The key forces an unmount and rebuild,
              and the instance effects rerun with it. */}
          {panes ? (
            /* Left = before, right = now, sharing one set of coordinates and one viewport: "unchanged things are the same
               screen pixel in both columns" is the whole value of two columns. */
            <div className="gb-panes" key="panes">
              <div className="gb-pane">
                {!prog && (
                  <DiffOverlay
                    delta={diff!} geom={pastGeom} renderedOnly={!!pastFlow} viewport={viewport} only={diffOnly}
                    side="past"
                    // Nodes filtered out by the view take their marks with them, or a ring of light with no owner would float in empty space.
                    visible={filtering ? resolved.visible : null}
                  />
                )}
                <div ref={mirrorElRef} className="gb-canvas" />
                <canvas ref={mirrorCanvasRef} className="gb-labels" />
                {scope.active && !diff!.before.nodes.length && <div role="status" className="gb-absent">{scope.missing}</div>}
                <div className="gb-pane-tag gb-glass gb-raised gb-round">{diff!.labels.before} · {strings.past}</div>
              </div>
              <div className="gb-pane">
                {!prog && (
                  <DiffOverlay
                    delta={diff!} geom={diffGeom} renderedOnly={!!flow} viewport={viewport} only={diffOnly}
                    side="now"
                    visible={filtering ? resolved.visible : null}
                  />
                )}
                <div ref={containerRef} className="gb-canvas" />
                <canvas ref={labelCanvasRef} className="gb-labels" />
                {scope.active && !diff!.after.nodes.length && <div role="status" className="gb-absent">{scope.missing}</div>}
                <div className="gb-pane-tag gb-glass gb-raised gb-round gb-pane-now">{diff!.labels.after} · {strings.now}</div>
              </div>
              {/* Which way time flows. Centered on the seam between the columns, **purely indicative**: takes no events, no width.
                  Built on a circle of radius 12.16: both sides of the 90° head are tangent to it, the shaft is its diameter and half the head's
                  height; the shaft is long enough that shaft : head is the golden ratio, and its area centroid sits on the seam (box centered, nudged 1.5px right). */}
              <div className="gb-flow" aria-hidden>
                <svg viewBox="-32 -25 64 50"><path d="M-31.84,-12.16 H7.52 V-24.32 L31.84,0 L7.52,24.32 V12.16 H-31.84 Z" fill={theme.canvas} /></svg>
              </div>
            </div>
          ) : (
            <div ref={containerRef} className="gb-canvas" key="solo" />
          )}
          {/* The text layer: stacked above cytoscape, so text is always above every node. Takes no events.
              The two diff columns each have one, in their own column. */}
          {!panes && scope.active && !model.nodes.length && <div role="status" className="gb-absent">{scope.missing}</div>}
          {!panes && <canvas ref={labelCanvasRef} className="gb-labels" />}
          {platesOn && (
            <svg className="gb-plane-labels" style={{ opacity: plateAlpha }}>
              <g transform={`translate(${viewport.pan.x},${viewport.pan.y}) scale(${viewport.zoom})`}>
                {plates.map((p) => (
                  <text
                    key={p.layer} data-gb-layer={p.layer} opacity={p.alpha ?? 1} x={p.anchor[0]} y={p.anchor[1]}
                    fontSize={22 / viewport.zoom} fill={plateInk(p.color).text} fontWeight={700}
                    stroke={theme.canvas} strokeWidth={4 / viewport.zoom} paintOrder="stroke"
                    style={{ userSelect: 'none', pointerEvents: 'auto', cursor: 'default' }}
                  >{p.label}</text>
                ))}
              </g>
            </svg>
          )}
        </div>
        {controls && (
          <Toolbar
            view={view} setView={setView}
            layers={layersHere} origins={scope.files} scope={scope}
            stats={stats}
            busy={!!prog} controls={controls}
            search={search} colorOf={colorOf} onPreview={preview} onPick={pick}
            inputRef={searchInputRef} onAdd={editable && (!scope.active || model.nodes.length > 0) ? startAdd : undefined}
            onRelayout={!diff ? relayout : undefined}
            onRestructure={!diff ? onRestructure : undefined}
            restructureContent={!diff ? restructureContent : undefined}
          />
        )}
        <div className="gb-footer">
          {(caption != null || model.errors.length > 0 || legend) && (
            /* Bottom left: the host's caption (if any) on top, the legend below. Top left is tools, bottom right is the camera. */
            <div className="gb-bl">
              {((caption != null && !legend) || model.errors.length > 0) && (
                <div className="gb-note gb-glass gb-raised gb-round">
                  {!legend && caption}
                  {model.errors.length > 0 && (
                    // The names must appear on this line. Reporting only a number, "16 sources could not be parsed" sends people back to
                    // try the files one by one, while locating them only takes printing the origin. The full list is in title.
                    <span className="gb-warn" title={model.errors.map((e) => `${e.origin}: ${e.message}`).join('\n')}>
                      {strings.parseErrors(model.errors.length,
                        model.errors.slice(0, 2).map((e) => e.origin).join(', ') + (model.errors.length > 2 ? ', …' : ''))}
                    </span>
                  )}
                </div>
              )}
              {legend && (
                <Legend
                  model={model} profile={lookProfile} theme={theme} flow={!!flow}
                  look={look} onLook={setLook} cy={liveCy} delta={diff}
                  hidden={{ nodes: view.hiddenNodeKinds ?? [], edges: view.hiddenEdgeKinds ?? [] }}
                  onToggle={(which, kind) => {
                    const key = which === 'nodes' ? 'hiddenNodeKinds' : 'hiddenEdgeKinds';
                    const cur = view[key] ?? [];
                    setView({ [key]: cur.includes(kind) ? cur.filter((x) => x !== kind) : [...cur, kind] });
                  }}
                  onEmphasis={setLegendEmphasis}
                  onShowAll={() => setView({ hiddenNodeKinds: [], hiddenEdgeKinds: [] })}
                  collapsed={legendCollapsed} onCollapsed={setLegendCollapsed} caption={note}
                />
              )}
            </div>
          )}
          {controls && (
            <ZoomDock
              onZoom={zoomBy} onFit={fit}
              checks={controls.issues !== false ? checks : undefined} report={props.issueReport} actions={props.issueActions}
            />
          )}
        </div>
        {prog && (
          <div className="gb-mask">
            <div className="gb-glass gb-raised gb-round gb-loading"><span className="gb-spin" />{prog.total > 0 ? strings.layingOut(prog.done, prog.total) : strings.preparing}</div>
          </div>
        )}
      </div>
      {!bare && <Drawer key={props.scopeKey}>{editPanel || details}</Drawer>}
    </ZoomBoundary>
    </EdgeMarks.Provider>
    </StringsContext.Provider>
  );
}

export type { SelectedNode };
