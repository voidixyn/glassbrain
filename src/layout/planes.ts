/* glassbrain · 2.5D layer projection
 *
 * The flat layout supplies each floor's ordering. On a raised floor, compact
 * empty strips, project its depth and separate the upright node footprints.
 * All plates share an envelope so corresponding places line up vertically.
 * Animate by interpolating between the original and the raised coordinates.
 */
import type { LayerSpec } from '../profile';
import { nodeDiameter, PLANE_HUES } from '../style';
import { relaxOverlaps, type RelaxNode } from './relax';

export interface PlaneOptions {
  /** Shear factor: larger is more "slanted". 0 = no slant (pure vertical stacking). */
  shear: number;
  /** Vertical squash: simulates looking down. */
  squash: number;
  /** Explicit vertical spacing per z level. By default the measured plate determines the spacing. */
  gap: number;
  /** Horizontal offset per z level. */
  dx: number;
  /** Explicit plate padding. By default it follows the measured glyphs. */
  pad: number;
}

/** Passing this complete preset selects fixed spacing and padding. When either field is omitted, preparePlanes measures it from the projected content. */
export const DEFAULT_PLANES: PlaneOptions = { shear: 0.55, squash: 0.5, gap: 460, dx: 0, pad: 90 };

export interface Plate {
  layer: string;
  label: string;
  color: string;
  /** Projected corners (graph coordinates), clockwise. */
  points: [number, number][];
  /** Opacity 0..1. The projection only gives the shape; the host fills it: unselected layers have no plate, and a plate fades with its layer. */
  alpha?: number;
  /** Layer label anchor. Placed at the plate's **inner** top-left corner: plates extend beyond the nodes, and a label outside
   *  is easily cut off by fit (fit only sees nodes). */
  anchor: [number, number];
}

export type Positions = Record<string, { x: number; y: number }>;

/** A layer's z: LayerSpec.z if given, else declaration order. */
export function layerZ(layers: LayerSpec[]): Map<string, number> {
  return new Map(layers.map((l, i) => [l.id, l.z ?? i]));
}

type Point = { x: number; y: number };
type Size = { w: number; h: number };
type FloorNode = RelaxNode & Point;
type Bounds = { left: number; right: number; top: number; bottom: number };

function bounds(): Bounds {
  return { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
}

function include(b: Bounds, x: number, y: number, w = 0, h = 0) {
  b.left = Math.min(b.left, x - w / 2);
  b.right = Math.max(b.right, x + w / 2);
  b.top = Math.min(b.top, y - h / 2);
  b.bottom = Math.max(b.bottom, y + h / 2);
}

/** Keep occupied intervals at their measured size. A strip of empty space
 * approaches one node-size of clearance continuously as its width grows. */
function compactAxis(nodes: FloorNode[], axis: 'x' | 'y', size: 'w' | 'h', clearance: number) {
  const start = (n: FloorNode) => n[axis] - n[size] / 2;
  const sorted = [...nodes].sort((a, b) => start(a) - start(b));
  let right = start(sorted[0]), removed = 0;
  for (const n of sorted) {
    const gap = Math.max(0, start(n) - right);
    removed += gap - clearance * Math.tanh(gap / clearance);
    right = Math.max(right, n[axis] + n[size] / 2);
    n[axis] -= removed;
  }
}

type Projection = { positions: Positions; plates: Plate[] };

/** Prepare both ends once; animation samples only linear interpolation.
 * Dimensions are measured in graph units, independent of zoom and viewport.
 * Optional framing affects the plates only. */
export function preparePlanes(
  positions: Positions, layerOf: Map<string, string>, layers: LayerSpec[],
  o: Partial<PlaneOptions> = {}, frame?: Set<string> | null,
  sizes: Record<string, Size> = {}, selected?: ReadonlySet<string> | null,
): (t: number) => Projection {
  const { shear, squash, dx } = { ...DEFAULT_PLANES, ...o };
  const z = layerZ(layers);
  // A filtered stack keeps the authored z order, then closes the vacated slots.
  if (selected) {
    const ordered = layers.filter(l => selected.has(l.id)).sort((a, b) => z.get(a.id)! - z.get(b.id)!);
    ordered.forEach((layer, rank) => z.set(layer.id, rank));
  }
  const floors = new Map<string, FloorNode[]>();
  const world = bounds();
  const base = nodeDiameter(0);
  let totalHeight = 0, count = 0;
  for (const [id, p] of Object.entries(positions)) {
    const lid = layerOf.get(id) ?? layers[0]?.id ?? 'default';
    if (selected && !selected.has(lid)) continue;
    const size = Object.hasOwn(sizes, id) ? sizes[id] : { w: base, h: base };
    const node = { ...p, ...size, id, fixed: false };
    const floor = floors.get(lid);
    if (floor) floor.push(node);
    else floors.set(lid, [node]);
    include(world, p.x, p.y);
    totalHeight += size.h;
    count++;
  }
  if (!count) return () => ({ positions: {}, plates: [] });
  const cx = (world.left + world.right) / 2, cy = (world.top + world.bottom) / 2;
  const clearance = Math.max(1, totalHeight / count);
  const pad = o.pad ?? clearance / 2;
  const target: Positions = Object.create(null);
  const visibleFloors = new Set<string>();
  const visible = bounds();
  const floorBounds = new Map<string, Bounds>();
  const slope = squash ? shear / squash : 0;
  let plateHeight = 0;
  let floorWidth = 0, floorDepth = 0;

  for (const nodes of floors.values()) {
    compactAxis(nodes, 'x', 'w', clearance);
    compactAxis(nodes, 'y', 'h', clearance);
    const footprint = bounds();
    for (const n of nodes) include(footprint, n.x, n.y, n.w, n.h);
    floorWidth = Math.max(floorWidth, footprint.right - footprint.left);
    floorDepth = Math.max(floorDepth, footprint.bottom - footprint.top);
  }
  // One depth projection for the whole stack, including its sparse floors.
  const depthScale = floorWidth / (Math.hypot(floorWidth, floorDepth) || 1);
  for (const [lid, nodes] of floors) {
    const projected: Positions = Object.create(null);
    for (const n of nodes) {
      const y = n.y * depthScale;
      projected[n.id] = { x: n.x + shear * y, y: squash * y };
    }
    // Glyphs and labels stay upright on the screen. Reserve their measured
    // footprints after the plane has tilted, before enclosing the floor.
    // Match the precision of GraphCanvas's measurements. The pass limit
    // bounds the cost of preparing a very dense floor on the UI thread.
    const spaced = relaxOverlaps(projected, nodes, 128, 1 / 64);
    const local = bounds();
    for (const n of nodes) {
      const p = spaced[n.id];
      // Undo the shear to measure a rectangular floor around upright glyphs.
      include(local, p.x - slope * p.y, p.y, n.w + Math.abs(slope) * n.h, n.h);
      target[n.id] = p;
    }
    floorBounds.set(lid, local);
    plateHeight = Math.max(plateHeight, local.bottom - local.top);
  }

  const verticalPad = pad * Math.abs(squash);
  const gap = o.gap ?? (plateHeight + 2 * verticalPad + clearance / 2);
  for (const [lid, nodes] of floors) {
    const local = floorBounds.get(lid)!;
    const mx = (local.left + local.right) / 2, my = (local.top + local.bottom) / 2;
    const zz = z.get(lid) ?? 0;
    for (const n of nodes) {
      const p = target[n.id];
      const front = p.x - slope * p.y - mx, y = p.y - my;
      if (!frame || frame.has(n.id)) {
        include(visible, front, y, n.w + Math.abs(slope) * n.h, n.h);
        visibleFloors.add(lid);
      }
      p.x = cx + shear * cy + front + slope * y + zz * dx;
      p.y = cy * squash + y - zz * gap;
    }
  }
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const sorted = layers.filter(l => visibleFloors.has(l.id)).sort((a, b) => z.get(a.id)! - z.get(b.id)!);
  return t => {
    const out: Positions = selected ? { ...target } : { ...positions };
    for (const [id, q] of Object.entries(target)) {
      const p = positions[id];
      out[id] = { x: mix(p.x, q.x, t), y: mix(p.y, q.y, t) };
    }
    const plates = sorted.map(l => {
      const zz = z.get(l.id)!;
      const corner = (u: number, v: number): [number, number] => {
        const x = cx + mix(visible.left - pad, visible.right + pad, u);
        const yOffset = mix(visible.top - verticalPad, visible.bottom + verticalPad, v);
        const depth = squash ? yOffset / squash : 0;
        return [mix(x, x + shear * (cy + depth) + zz * dx, t),
          mix(cy + depth, cy * squash + yOffset - zz * gap, t)];
      };
      return { layer: l.id, label: l.label, color: l.color ?? PLANE_HUES[layers.indexOf(l) % PLANE_HUES.length],
        points: [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)], anchor: corner(0.03, 0.14) };
    });
    return { positions: out, plates };
  };
}

export function projectPlanes(positions: Positions, layerOf: Map<string, string>, layers: LayerSpec[],
  o: Partial<PlaneOptions> = {}, t = 1, frame?: Set<string> | null, sizes?: Record<string, Size>): Projection {
  return preparePlanes(positions, layerOf, layers, o, frame, sizes)(t);
}
