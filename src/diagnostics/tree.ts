/* CLI · `glassbrain tree`: the containment tree as text, for people and for agents.
 *
 * The tree is the product, so it is worth reading — but a graph with a thousand nodes must never dump a thousand
 * lines into an agent's context. Defaults: three levels, twelve siblings per container, two hundred lines. Everything
 * left out is counted, never silently dropped: `12 nodes · 3 deep`, `… 8 more`, `… 41 more lines`.
 *
 * Expanded nodes carry their outgoing relations in parentheses (`kind::label`), which is where a tree stops being an
 * outline and starts being the graph.
 */
import type { GraphModel, GraphNode } from '../model';
import { childrenMap, deriveLayers, orderedChildren } from '../layers';
import { structureOf } from './shape';
import { kindDistribution, type KindDistribution } from './kinds';

import { treeRows } from '../prompts/tree';

export interface TreeEntry {
  id: string | null;
  label: string;
  /** 0 = a root (or the node named by --path). */
  depth: number;
  layer?: string;
  /** Position among its siblings, when the parent is a numbered list. */
  order?: number;
  /** Nodes inside this one (descendants, not counting itself). */
  nodes: number;
  /** Levels below this one. */
  deep: number;
  /** Has children, but sits at the depth limit. */
  collapsed: boolean;
  edges: string[];
  text: string;
}

export interface TreeResult {
  header: string;
  kinds: { nodes: KindDistribution; edges: KindDistribution };
  entries: TreeEntry[];
  /** Body lines left out by the line limit. */
  more: number;
}

export interface TreeOptions {
  title: string;
  depth?: number;
  /** Show only this node: its ancestor chain, then its subtree. */
  path?: string;
  /** Only the nodes with no parent (and the ones whose parent is missing). */
  orphans?: boolean;
  /** Siblings listed per container before `… N more`. */
  perNode?: number;
  /** Hard limit on body lines. */
  maxLines?: number;
}

const MAX_SIBLINGS = 12;
const MAX_LINES = 200;
const MAX_EDGES = 6;

export function tree(model: GraphModel, opts: TreeOptions): TreeResult {
  const derived = deriveLayers(model);
  const layerOf = (n: GraphNode) => derived.layerOf.get(n.id);
  const labelOf = (id: string) => model.index.get(id)?.label ?? id;
  const depth = Math.max(1, opts.depth ?? 3);
  const perNode = Math.max(1, opts.perNode ?? MAX_SIBLINGS);
  const maxLines = Math.max(1, opts.maxLines ?? MAX_LINES);

  const kids = childrenMap(model);

  // Size and height of every subtree, once. A parent cycle (validation reports it) must not hang the traversal.
  const size = new Map<string, number>();
  const height = new Map<string, number>();
  const measuring = new Set<string>();
  const measure = (id: string): number => {
    const hit = size.get(id);
    if (hit !== undefined) return hit;
    if (measuring.has(id)) return 1;
    measuring.add(id);
    let total = 1;
    let tall = 0;
    for (const k of kids.get(id) ?? []) {
      total += measure(k.id);
      tall = Math.max(tall, (height.get(k.id) ?? 0) + 1);
    }
    measuring.delete(id);
    size.set(id, total);
    height.set(id, tall);
    return total;
  };
  for (const n of model.nodes) measure(n.id);

  const bySize = (a: GraphNode, b: GraphNode) =>
    (size.get(b.id) ?? 1) - (size.get(a.id) ?? 1) || labelOf(a.id).localeCompare(labelOf(b.id));
  const sorted = new Map<string, GraphNode[]>();
  for (const [id, list] of kids) {
    // A numbered list is read in its own order; anything else is read biggest-first.
    sorted.set(id, orderedChildren(kids, id, model.index.get(id)?.data?.unordered === true) ?? [...list].sort(bySize));
  }

  const outgoing = new Map<string, string[]>();
  for (const e of model.edges) {
    if (!model.index.has(e.source) || !model.index.has(e.target)) continue;
    const item = treeRows.edge(e.kind, labelOf(e.target));
    const arr = outgoing.get(e.source);
    if (arr) arr.push(item);
    else outgoing.set(e.source, [item]);
  }
  for (const list of outgoing.values()) list.sort();

  const entries: TreeEntry[] = [];
  const broken = (n: GraphNode) => n.parent && !model.index.has(n.parent);

  const visit = (node: GraphNode, level: number, prefix: string, connector: string) => {
    const list = sorted.get(node.id) ?? [];
    const canExpand = level + 1 < depth && list.length > 0;
    const collapsed = list.length > 0 && !canExpand;
    const inside = (size.get(node.id) ?? 1) - 1;
    const tall = height.get(node.id) ?? 0;
    const edges = collapsed ? [] : outgoing.get(node.id) ?? [];
    const label = treeRows.label(labelOf(node.id), !!broken(node));
    const order = node.parent && model.index.get(node.parent)?.data?.unordered === true ? undefined : node.order;
    const entry = {
      id: node.id,
      label,
      depth: level,
      layer: layerOf(node),
      ...(typeof order === 'number' ? { order } : {}),
      nodes: inside,
      deep: tall,
      collapsed,
      edges,
    };
    entries.push({ ...entry, text: treeRows.node(entry, prefix + connector, labelOf(node.id) !== node.id, MAX_EDGES) });
    if (!canExpand) return;
    const shown = list.slice(0, perNode);
    const childPrefix = prefix + (level === 0 ? '' : connector.includes('└') ? '   ' : '│  ');
    shown.forEach((child, i) => {
      const last = i === shown.length - 1 && list.length <= perNode;
      visit(child, level + 1, childPrefix, last ? '└─ ' : '├─ ');
    });
    if (list.length > perNode) {
      entries.push({
        id: null,
        label: treeRows.more(list.length - perNode),
        depth: level + 1,
        nodes: 0,
        deep: 0,
        collapsed: false,
        edges: [],
        text: `${childPrefix}└─ ${treeRows.more(list.length - perNode)}`,
      });
    }
  };

  const structure = structureOf(model);
  let header = treeRows.header(opts.title, structure);

  const kinds = { nodes: kindDistribution(model.nodes), edges: kindDistribution(model.edges) };

  const roots = model.nodes.filter((n) => !n.parent || broken(n));
  if (opts.path) {
    const start = model.index.get(opts.path);
    if (!start) throw new Error(`no node "${opts.path}" in ${opts.title}`);
    const chain: string[] = [];
    let up = start.parent;
    const seen = new Set<string>([start.id]);
    while (up && model.index.has(up) && !seen.has(up)) {
      seen.add(up);
      chain.unshift(labelOf(up));
      up = model.index.get(up)?.parent;
    }
    header += treeRows.path([...chain, labelOf(start.id)]);
    visit(start, 0, '', '');
  } else if (opts.orphans) {
    for (const n of roots.slice(0, perNode)) {
      const inside = (size.get(n.id) ?? 1) - 1;
      const label = treeRows.label(labelOf(n.id), !!broken(n));
      entries.push({
        id: n.id,
        label,
        depth: 0,
        layer: layerOf(n),
        nodes: inside,
        deep: height.get(n.id) ?? 0,
        collapsed: true,
        edges: [],
        text: treeRows.orphan(label, inside),
      });
    }
    if (roots.length > perNode) {
      entries.push({ id: null, label: treeRows.more(roots.length - perNode), depth: 0, nodes: 0, deep: 0, collapsed: false, edges: [], text: treeRows.more(roots.length - perNode) });
    }
  } else {
    const shown = roots.slice(0, perNode);
    shown.forEach((root) => visit(root, 0, '', ''));
    if (roots.length > perNode) {
      entries.push({ id: null, label: treeRows.more(roots.length - perNode), depth: 0, nodes: 0, deep: 0, collapsed: false, edges: [], text: treeRows.more(roots.length - perNode, ' roots') });
    }
  }

  const more = Math.max(0, entries.length - maxLines);
  return { header, kinds, entries: more ? entries.slice(0, maxLines) : entries, more };
}
