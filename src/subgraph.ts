import { buildModel, EMPTY_MODEL, indexModel, originsOfNode, type GraphModel } from './model';
import { deriveLayers } from './layers';
import type { GraphView } from './view';

/** Resolve against one version, before layout or diff. Parent pointers beyond the
 * boundary belong to the full detail/edit model, never to the local layout. */
export function projectSubgraph(model: GraphModel, view: Pick<GraphView, 'subtree' | 'origins'>): GraphModel {
  let ids: Set<string>;
  if (view.subtree) {
    if (!model.index.has(view.subtree)) return EMPTY_MODEL;
    ids = indexModel(model).subtreeOf(view.subtree);
  } else if (view.origins?.length) {
    const sources = new Set(view.origins);
    ids = new Set(model.nodes.filter(n => originsOfNode(n).some(o => sources.has(o))).map(n => n.id));
    for (const e of model.edges) if (e.origin && sources.has(e.origin)) {
      if (model.index.has(e.source)) ids.add(e.source);
      if (model.index.has(e.target)) ids.add(e.target);
    }
    includeAncestors(model, ids);
  } else return model;
  return restrictModel(model, ids);
}

/** Flow measures the selected branches and their ancestor paths before placing any families. */
export function projectLayers(model: GraphModel, layers: readonly string[] | null | undefined, defaultLayer: string): GraphModel {
  if (!layers?.length) return model;
  const selected = new Set(layers);
  const ids = new Set(model.nodes.filter(n => selected.has(n.layer ?? defaultLayer)).map(n => n.id));
  includeAncestors(model, ids);
  return restrictModel(model, ids);
}

function includeAncestors(model: GraphModel, ids: Set<string>) {
  for (const id of ids) {
    const parent = model.index.get(id)?.parent;
    if (parent && model.index.has(parent)) ids.add(parent);
  }
}

function restrictModel(model: GraphModel, ids: Set<string>) {
  const nodes = model.nodes.filter(n => ids.has(n.id)).map(n =>
    n.parent && !ids.has(n.parent) ? { ...n, parent: undefined, order: undefined } : n);
  return buildModel(nodes, model.edges.filter(e => ids.has(e.source) && ids.has(e.target)));
}

/** Apply presentation-only membership to a version or comparison union. */
export function withFloorMembership(model: GraphModel, layerOf: Map<string, string>) {
  if (model.nodes.every(n => n.layer === layerOf.get(n.id))) return model;
  const nodes = model.nodes.map(n => ({ ...n, layer: layerOf.get(n.id) }));
  return { ...model, ...buildModel(nodes, model.edges, model.errors) };
}

export function subgraphFloors(model: GraphModel, colors: string[]) {
  const floors = deriveLayers(model, colors);
  return { ...floors, model: withFloorMembership(model, floors.layerOf) };
}
