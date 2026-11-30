import type { PaintLayers } from '../paint';
import { mixHex, NODE_BASE } from '../style';
import { flowFrames, glyph, include, layoutFlow, type Bounds, type FlowTree } from '../layout/flow';

/** Calculate the same layout with the renderer's actual stylesheet dimensions
 * (profile shapes, content weights and size presets included). */
export function placeFlow(cy: any, tree: FlowTree) {
  const ink = new Map<string, Bounds>();
  const radius = (id: string) => {
    const n = cy.$id(id);
    return Math.max(n.outerWidth(), n.outerHeight()) / 2;
  };
  for (const { id } of tree.families) {
    const n = cy.$id(id), r = radius(id), pos = n.position();
    const bb = n.boundingBox({ includeLabels: true, includeOverlays: false, includeUnderlays: false, useCache: false });
    // Captions have a screen-space font in the shared readability layer.
    // Reserve their horizontal span at the scale where a base dot and one
    // line of text have equal height, independently of current camera zoom.
    const label = n.boundingBox({ includeNodes: false, includeLabels: true, includeOverlays: false, includeUnderlays: false });
    const font = n.numericStyle('font-size');
    const textWidth = font > 0 ? label.w * Math.max(1, NODE_BASE / font) : 0;
    const right = n.data('flowLabelSide') === 'right';
    ink.set(id, { x1: Math.min(-r, bb.x1 - pos.x, right ? -r : -textWidth / 2),
      x2: Math.max(r, bb.x2 - pos.x, right ? r + textWidth : textWidth / 2),
      y1: Math.min(-r, bb.y1 - pos.y), y2: Math.max(r, bb.y2 - pos.y) });
  }
  const g = { ...layoutFlow(tree, radius, id => ink.get(id)!), tree, ink };
  cy.scratch('_gbFlow', g);
  return g;
}

const FEATHER_PX = 8;
const RAIL_TRANSMISSION = .13;
const TINT_OPACITY = .20;

// Distances along the actual node-to-node shaft, as fractions of its length.
// Intersecting its ray with the source frame also works while the nodes move.
function railFade(edge: any, box: Bounds, zoom: number, opacity: number) {
  const source = edge.source(), target = edge.target(), from = source.position(), to = target.position();
  const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy);
  if (!length) return;
  const radius = (n: any) => Math.max(n.outerWidth(), n.outerHeight()) / 2;
  const r = radius(source), sourceRim = r / length, tip = 1 - radius(target) / length;
  const cross = (delta: number, lo: number, hi: number) => delta ? (delta > 0 ? hi : lo) / delta : Infinity;
  const rimX = cross(dx, box.x1 - from.x, box.x2 - from.x);
  const rimY = cross(dy, Math.min(box.y1 - from.y, -r), box.y2 - from.y);
  const feather = Math.min(FEATHER_PX / (zoom * length), (tip - sourceRim) / 3);
  if (feather <= 0) return;
  const boundary = Math.min(rimX, rimY, tip - feather);
  if (boundary <= sourceRim) return;
  const entry = Math.min(feather, sourceRim, (boundary - sourceRim) / 3);
  const inset = .75 * entry;
  const start = sourceRim - inset, inside = start + entry;
  const shift = dx > 0 && rimX <= rimY ? inset : 0;
  const exit = boundary - shift;
  const clear = exit + Math.min(2 * feather, (tip - boundary) / 3);
  return { x: from.x, y: from.y, dx, dy, length, start, inside, exit, clear, loss: opacity * (1 - RAIL_TRANSMISSION) };
}

/** Compose frame faces around ordinary element batches using live node positions. */
export function installFlowFrames(cy: any, tree: FlowTree, background: () => string, strength: (id: string) => number): PaintLayers {
  const nodes = new Map(tree.families.map(f => [f.id, cy.$id(f.id)]));
  const atDepth: string[][] = [];
  const depthOf = new Map<string, number>();
  for (const { id, kids, depth } of tree.families) {
    depthOf.set(id, depth);
    if (!atDepth[depth]) atDepth[depth] = [];
    if (kids.length) atDepth[depth].push(id);
  }
  const faces = new Map<string, { tint: string; border: string; radius: number }>();
  let frames: ReturnType<typeof flowFrames>;
  const fades = new Map<string, ReturnType<typeof railFade>>();
  let dirty = true, zoom = 0;
  function prepare() {
    if (dirty || zoom !== cy.zoom()) fades.clear();
    zoom = cy.zoom();
    if (!dirty) return;
    const ink = cy.scratch('_gbFlow')?.ink;
    frames = flowFrames(tree, id => {
      const node = nodes.get(id);
      if (!node.visible()) return;
      const p = node.position(), r = Math.max(node.outerWidth(), node.outerHeight()) / 2;
      const bounds = glyph(p.x, p.y, r), label = ink?.get(id);
      if (label) include(bounds, label, p.x, p.y);
      return { ink: bounds, entryY: p.y, opacity: node.effectiveOpacity() };
    });
    faces.clear();
    const canvas = background();
    for (const level of atDepth) for (const id of level) {
      const f = frames.get(id)?.bounds;
      if (!f) continue;
      const n = nodes.get(id);
      const rgb = n.pstyle('background-color').value as number[];
      const border = '#' + rgb.slice(0, 3).map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
      const tint = mixHex(canvas, border, .28);
      faces.set(id, { tint, border, radius: Math.min(14, (f.x2 - f.x1) / 4, (f.y2 - f.y1) / 4) });
    }
    dirty = false;
  }

  cy.scratch('_gbFrameBounds', (id: string) => {
    prepare();
    return frames.get(id)?.bounds;
  });

  const edgeDepth = (e: any) => e.hasClass('gb-flow-order') ? depthOf.get(e.data('source')) : undefined;

  function fadeOf(edge: any) {
    const source = edge.data('source'), frame = frames.get(source);
    if (!frame || !edge.hasClass('gb-flow-order') || !strength(source)) return;
    const id = edge.id();
    if (!fades.has(id)) fades.set(id, railFade(edge, frame.bounds, zoom, frame.opacity));
    return fades.get(id);
  }
  function shaft(ctx: CanvasRenderingContext2D, edge: any, modelSpace = false, alpha = 1) {
    const m = fadeOf(edge);
    if (!m) return;
    const p = modelSpace ? m : edge.source().renderedPosition(), scale = modelSpace ? 1 : zoom;
    const brush = ctx.createLinearGradient(p.x, p.y, p.x + m.dx * scale, p.y + m.dy * scale);
    const rgb = edge.pstyle('line-color').value.slice(0, 3).join(',');
    const ink = (a: number) => `rgba(${rgb},${a * alpha})`;
    brush.addColorStop(m.start, ink(1));
    brush.addColorStop(m.inside, ink(1 - m.loss));
    brush.addColorStop(m.exit, ink(1 - m.loss));
    brush.addColorStop(m.clear, ink(1));
    return brush;
  }

  const compose: PaintLayers['compose'] = (ctx, items, element, paint, modelSpace) => {
    prepare();
    const lanes: typeof items[] = [];
    const foreground: typeof items = [];
    for (const item of items) {
      const e = element(item);
      const depth = edgeDepth(e);
      if (depth === undefined) foreground.push(item);
      else (lanes[depth] ??= []).push(item);
    }
    const z = cy.zoom(), pan = cy.pan(), extent = cy.extent();
    for (let depth = 0; depth < atDepth.length; depth++) {
      ctx.save();
      if (!modelSpace) ctx.transform(z, 0, 0, z, pan.x, pan.y);
      ctx.setLineDash([]);
      for (const id of atDepth[depth]) {
        const frame = frames.get(id);
        if (!frame) continue;
        const f = frame.bounds;
        if (f.x1 > extent.x2 || f.x2 < extent.x1 || f.y1 > extent.y2 || f.y2 < extent.y1) continue;
        const emphasis = strength(id);
        if (!emphasis) continue;
        const face = faces.get(id)!;
        ctx.beginPath(); ctx.roundRect(f.x1, f.y1, f.x2 - f.x1, f.y2 - f.y1, face.radius);
        ctx.fillStyle = face.tint; ctx.globalAlpha = frame.opacity * TINT_OPACITY; ctx.fill();
        ctx.strokeStyle = face.border; ctx.globalAlpha = .52 * frame.opacity * emphasis;
        ctx.lineWidth = Math.min(1.2 / z, 2); ctx.stroke();
      }
      ctx.restore();
      if (lanes[depth]) paint(lanes[depth]);
    }
    if (foreground.length) paint(foreground);
  };

  // The two half-opacity points delimit the part that yields pointer hits.
  const hitTest: PaintLayers['hitTest'] = (x, y) => {
    prepare();
    return e => {
      const m = fadeOf(e);
      if (!m || m.loss <= .5) return true;
      const t = ((x - m.x) * m.dx + (y - m.y) * m.dy) / (m.length * m.length);
      const half = .5 / m.loss;
      return t < m.start + (m.inside - m.start) * half || t > m.clear - (m.clear - m.exit) * half;
    };
  };

  cy.on('position style data add remove scratch', () => { dirty = true; });
  // Compare and hosts that turn off readability use Cytoscape's own cached
  // element renderer. Insert the same frames between its batches, too.
  const renderer = cy.renderer(), original = renderer.drawLayeredElements;
  renderer.drawLayeredElements = (ctx: CanvasRenderingContext2D, elements: any[], ratio: number, extent: Bounds) =>
    compose(ctx, elements, e => e, batch => renderer.drawCachedElements(ctx, batch, ratio, extent), true);
  const nativeStroke = renderer.eleStrokeStyle;
  renderer.eleStrokeStyle = (ctx: CanvasRenderingContext2D, edge: any, alpha: number) => {
    prepare();
    const brush = shaft(ctx, edge, true, alpha);
    if (brush) ctx.strokeStyle = brush;
    else nativeStroke.call(renderer, ctx, edge, alpha);
  };
  const find = renderer.findNearestElements;
  renderer.findNearestElements = (x: number, y: number, ...args: any[]) =>
    find.call(renderer, x, y, ...args).filter(hitTest(x, y));
  cy.one('destroy', () => {
    renderer.drawLayeredElements = original; renderer.findNearestElements = find; renderer.eleStrokeStyle = nativeStroke;
  });
  return { compose, hitTest, stroke: shaft };
}
