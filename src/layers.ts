/* Structural floors are the direct branches of a single root, or the roots of a forest. */
import { buildModel, type GraphModel, type GraphNode } from './model';
import type { LayerSpec } from './profile';

export interface DerivedLayers {
  /** Empty when the graph has fewer than two top-level branches. */
  layers: LayerSpec[];
  /** node id → layer id. Empty when `layers` is empty. */
  layerOf: Map<string, string>;
  /** The node whose children are the layers (the graph root), for messages. */
  anchor?: string;
}

const EMPTY: DerivedLayers = { layers: [], layerOf: new Map() };

/** Ordered children of `id`, or null when that run is not ordered (all of them carry a distinct order, or none does). */
export function orderedChildren(children: Gy, id: string, unordered = false): GraphNode[] | null {
  if (unordered) return null;
  const kids = children.get(id) ?? [];
  if (kids.length < 2) return null;
  const withOrder = kids.filter((n) => typeof n.order === 'number' && Number.isFinite(n.order));
  if (withOrder.length !== kids.length) return null;
  const seen = new Set<number>();
  for (const k of withOrder) {
    if (seen.has(k.order!)) return null;
    seen.add(k.order!);
  }
  return [...kids].sort((a, b) => a.order! - b.order!);
}

type Gy = Map<string, GraphNode[]>;

export function childrenMap(model: GraphModel): Gy {
  const out: Gy = new Map();
  for (const n of model.nodes) {
    if (!n.parent || !model.index.has(n.parent)) continue;
    const arr = out.get(n.parent);
    arr ? arr.push(n) : out.set(n.parent, [n]);
  }
  return out;
}

export function deriveLayers(model: GraphModel, colors: string[] = []): DerivedLayers {
  if (!model.nodes.length) return EMPTY;
  const children = childrenMap(model);
  const roots = model.nodes.filter((n) => !n.parent || !model.index.has(n.parent));
  const anchor = roots.length === 1 ? roots[0] : undefined;
  const branches = anchor ? children.get(anchor.id) ?? [] : roots;
  if (branches.length < 2) return EMPTY;
  // Native order records the written child position even when the group is unordered.
  const ordered = branches.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));

  const layers: LayerSpec[] = ordered.map((n, i) => ({
    id: n.id,
    label: n.label || n.id,
    z: i,
    ...(colors[i] ? { color: colors[i] } : {}),
  }));
  const layerOf = new Map<string, string>();
  for (const [i, layer] of ordered.entries()) {
    const stack = [layer.id];
    while (stack.length) {
      const id = stack.pop()!;
      layerOf.set(id, layers[i].id);
      for (const k of children.get(id) ?? []) stack.push(k.id);
    }
  }
  // The anchor stands for the whole, so it joins the first floor instead of floating on one of its own.
  // With no single root there is no anchor; each top-level tree is already a floor.
  if (anchor) layerOf.set(anchor.id, layers[0].id);
  return { layers, layerOf, anchor: anchor?.id };
}

/** Layers in reading order for a node id, for messages and the outline. */
export function layerIndexOf(derived: DerivedLayers, id: string): number {
  const lid = derived.layerOf.get(id);
  return lid ? derived.layers.findIndex((l) => l.id === lid) : -1;
}

/** Hide the floor anchor only in the drawing, leaving detail, diff and edit models intact. */
export function layerView(model: GraphModel, anchor?: string): GraphModel {
  if (!anchor || !model.index.has(anchor)) return model;
  const unordered = model.index.get(anchor)?.data?.unordered === true;
  const nodes = model.nodes.filter(n => n.id !== anchor).map(n =>
    unordered && n.parent === anchor ? { ...n, order: undefined } : n);
  return buildModel(nodes, model.edges.filter(e => e.source !== anchor && e.target !== anchor), model.errors);
}
