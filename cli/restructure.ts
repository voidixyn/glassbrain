import { buildModel } from '../src/model';
import { toPhysical } from '../src/profile';
/* Conservative structure operations. Q1 measures evidence; Q2 proposes a group.
* No score grants permission to delete knowledge. Default operations only build
* explicit path containment, join roots, and repair conflicting sibling numbers.
* Group suggestions need --group; their label is explicitly structural, not inferred meaning.
*/
import type { GraphModel } from '../src/model';
import { shellArg } from '../src/shell';
import { analyzeShape } from '../src/diagnostics/shape';
export interface PlanNode {
  id: string;
  label: string;
  kind?: string;
  parent: string | null;
  order?: number;
  seq?: number;
  data: Record<string, unknown>;
}
export interface Move {
  id: string;
  from: string | null;
  to: string | null;
  why: string;
}
export interface Created {
  id: string;
  label: string;
  kind: string;
  parent: string | null;
}
export interface Removed {
  id: string;
  label: string;
  kind?: string;
  why: string;
}
export interface Suggestion {
  parent: string;
  members: string[];
  within: number;
  outside: number;
  cost: {
    created: number;
    moved: number;
  };
  reason: string;
}
export interface RestructureResult {
  nodes: PlanNode[];
  edges: {
    source: string;
    target: string;
    kind?: string;
    label?: string;
    weight?: number;
    data: Record<string, unknown>;
  }[];
  moves: Move[];
  wraps: string[];
  created: Created[];
  removed: Removed[];
  before: number;
  after: number;
  beforeFlat: boolean;
  ladder: {
    kind: string;
    depth: number;
    count: number;
  }[];
  orders: {
    id: string;
    from: number | null;
    to: number;
  }[];
  suggestions: Suggestion[];
  note?: string;
}
export function restructure(input: PlanNode[], edges: RestructureResult['edges'], opts: {
  title?: string;
  group?: string[];
} = {}): RestructureResult {
  const nodes = input.map(n => ({ ...n, data: { ...n.data } }));
  const byId = new Map(nodes.map(n => [n.id, n]));
  if (byId.size !== nodes.length)
    throw new Error('duplicate ids: resolve them before restructure');
  const done = new Set<string>();
  for (const n of nodes) {
    const seen = new Set<string>();
    let cur: PlanNode | undefined = n;
    while (cur && !done.has(cur.id)) {
      if (seen.has(cur.id))
        throw new Error('parent cycle: repair it before restructure');
      seen.add(cur.id);
      if (cur.parent && !byId.has(cur.parent))
        throw new Error(`unknown parent ${cur.parent}: repair it before restructure`);
      cur = cur.parent ? byId.get(cur.parent) : undefined;
    }
    for (const id of seen)
      done.add(id);
  }
  for (const e of edges)
    if (!byId.has(e.source) || !byId.has(e.target))
      throw new Error('dangling edge: repair endpoints before restructure');
  const before = analyzeShape(nodes).peak, beforeFlat = !nodes.some(n => n.parent);
  const created: Created[] = [], moves: Move[] = [], orders: RestructureResult['orders'] = [];
  const unique = (base: string) => { let id = base, i = 2; while (byId.has(id))
    id = `${base}-${i++}`; return id; };
  const add = (label: string, kind: string, parent: string | null, base = 'group'): PlanNode => {
    const n: PlanNode = { id: unique(base), label, kind, parent, data: {} };
    nodes.push(n);
    byId.set(n.id, n);
    created.push({ id: n.id, label, kind, parent });
    return n;
  };
  const move = (n: PlanNode, parent: string, why: string) => { moves.push({ id: n.id, from: n.parent, to: parent, why }); n.parent = parent; };
  // Paths provide explicit grouping evidence. New ids cannot overwrite original nodes.
  if (beforeFlat) {
    const paths = new Map<string, PlanNode>();
    const ensure = (p: string, isFile = false): PlanNode => {
      const key = `${isFile ? 'f' : 'd'}:${p}`;
      const found = paths.get(key);
      if (found)
        return found;
      const slash = p.lastIndexOf('/');
      const parent = slash > 0 ? ensure(p.slice(0, slash)).id : null;
      const n = add(p.slice(slash + 1) || p, isFile ? 'file' : 'folder', parent, isFile ? 'file' : 'folder');
      paths.set(key, n);
      return n;
    };
    for (const n of [...input]) {
      const raw = typeof n.data.source_file === 'string' ? n.data.source_file : n.id.includes('/') ? n.id.split('#')[0] : null;
      if (raw && raw.includes('/'))
        move(byId.get(n.id)!, ensure(raw, true).id, 'explicit source path');
    }
  }
  const roots = nodes.filter(n => !n.parent);
  if (roots.length > 1) {
    const root = add(opts.title?.trim() || 'Overview', 'overview', null, 'root');
    for (const n of roots)
      move(n, root.id, 'one root');
  }
  const analysis = analyzeShape(nodes);
  const suggestions: Suggestion[] = [];
  for (const b of analysis.branches) {
    if (b.score < .20 || !b.closest || b.children.length < 3)
      continue;
    // Grow close sibling sets, not just a pair: a third equal member is evidence
    // for the same group rather than an outsider that invalidates the suggestion.
    const seen = new Set<string>();
    const ordered = b.children.map(id => byId.get(id)!).sort((a, b) => (a.order ?? a.seq ?? 0) - (b.order ?? b.seq ?? 0));
    for (const seed of b.pairs.slice(0, 6)) {
      const members = [seed.a, seed.b];
      for (const id of b.children) {
        if (!members.includes(id) && members.every(m => analysis.distance(m, id) <= seed.distance + .12)) members.push(id);
      }
      if (members.length === b.children.length) continue;
      const key = [...members].sort().join('\0');
      if (seen.has(key)) continue;
      seen.add(key);
      let within = 0, outside = Infinity;
      for (const m of members) for (const id of b.children) {
        const d = analysis.distance(m, id);
        if (members.includes(id)) within = Math.max(within, d);
        else outside = Math.min(outside, d);
      }
      if (outside - within < .15) continue;
      const indices = ordered.map((n, i) => members.includes(n.id) ? i : -1).filter(i => i >= 0);
      if (byId.get(b.parent)?.data.unordered !== true && ordered.every(n => n.order !== undefined) && Math.max(...indices) - Math.min(...indices) + 1 !== members.length) continue;
      suggestions.push({ parent: b.parent, members: ordered.filter(n => members.includes(n.id)).map(n => n.id),
        within: +within.toFixed(6), outside: +outside.toFixed(6), cost: { created: 1, moved: members.length },
        reason: 'This sibling set is structurally closer within than to every outsider. Inspect the named nodes in tree; group only if their meanings belong together.' });
    }
  }

  if (opts.group) {
    const picked = opts.group.map(id => byId.get(id));
    if (picked.length < 2 || picked.some(n => !n) || new Set(opts.group).size !== picked.length)
      throw new Error('--group needs two or more distinct existing sibling ids');
    const members = picked as PlanNode[], parent = members[0].parent;
    if (!parent || members.some(n => n.parent !== parent))
      throw new Error('--group members must have the same parent');
    const siblings = nodes.filter(n => n.parent === parent).sort((a, b) => (a.order ?? a.seq ?? 0) - (b.order ?? b.seq ?? 0));
    if (members.length === siblings.length)
      throw new Error('grouping every sibling adds no distinction');
    const unordered = byId.get(parent)?.data.unordered === true;
    const numbered = !unordered && siblings.every(n => n.order !== undefined);
    const indices = siblings.map((n, i) => opts.group!.includes(n.id) ? i : -1).filter(i => i >= 0);
    if (numbered && Math.max(...indices) - Math.min(...indices) + 1 !== members.length)
      throw new Error('ordered group members must be consecutive');
    const label = siblings.filter(n => opts.group!.includes(n.id)).map(n => n.label || n.id).join(' & ');
    const group = add(label, 'group', parent);
    if (unordered) group.data.unordered = true;
    if (numbered)
      group.order = Math.min(...members.map(n => n.order!));
    for (const n of members)
      move(n, group.id, 'explicit --group selection');
  }
  const children = new Map<string, PlanNode[]>();
  for (const n of nodes)
    if (n.parent) {
      const xs = children.get(n.parent) ?? [];
      xs.push(n);
      children.set(n.parent, xs);
    }
  for (const kids of children.values()) {
    const values = kids.filter(n => n.order !== undefined).map(n => n.order!);
    if (!values.length)
      continue; // Explicitly unordered means unordered, including after a second pass.
    if (values.length === kids.length && new Set(values).size === values.length && values.every(n => Number.isFinite(n) && n > 0))
      continue;
    kids.sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || (a.seq ?? 0) - (b.seq ?? 0));
    kids.forEach((n, i) => { if (n.order !== i + 1)
      orders.push({ id: n.id, from: n.order ?? null, to: i + 1 }); n.order = i + 1; });
  }
  const after = analyzeShape(nodes).peak;
  return { nodes, edges, moves, created, removed: [], wraps: created.filter(n => n.kind === 'group').map(n => n.id), before, after, beforeFlat, ladder: [], orders, suggestions,
    note: 'Structure pressure is not correctness. No original node or relation was removed. Group suggestions require --group; lower pressure after grouping is not proof of improvement.' };
}
/** Shared by the CLI plan and the viewer before Apply. Group moves with the same source and destination. */
export function repairLines(r: RestructureResult): string[] {
  const lines: string[] = [];
  const root = 'top level';
  for (const n of r.created)
    lines.push(`Create ${n.label} [${n.id}] under ${n.parent ?? root}`);
  const moves = new Map<string, { from: string; to: string; why: string; ids: string[] }>();
  for (const m of r.moves) {
    const key = JSON.stringify([m.from, m.to, m.why]);
    const group = moves.get(key) ?? { from: m.from ?? root, to: m.to ?? root, why: m.why, ids: [] };
    group.ids.push(m.id);
    moves.set(key, group);
  }
  for (const m of moves.values())
    lines.push(`${m.from} → ${m.to} · ${m.ids.join(', ')} (${m.why})`);
  for (const o of r.orders)
    lines.push(`Reorder ${o.id}: ${o.from ?? 'unset'} → ${o.to}`);
  return lines;
}

export function planText(r: RestructureResult, title: string, inputPath = '<path>'): string {
  const repairs = repairLines(r);
  const lines = [`${title} — ${repairs.length ? 'Planned changes' : 'No automatic changes needed.'}`, ...repairs.map(line => '  ' + line)];
  if (r.suggestions.length) lines.push('Optional groups · These siblings have similar branches. Group them if they share a subject.');
  for (const s of r.suggestions) {
    const members = s.members.join(',');
    lines.push(`  ${s.parent} → one new group for ${s.members.join(', ')}`);
    if (s.members.every(id => !id.includes(','))) lines.push(`    glassbrain restructure ${inputPath} --group ${shellArg(members)}`);
  }
  return lines.join('\n');
}
export function planNodesOf(model: GraphModel): PlanNode[] {
  return model.nodes.map((n, seq) => ({
    id: n.id,
    label: n.label,
    kind: n.kind,
    parent: n.parent ?? null,
    order: n.order,
    seq,
    data: (n.data ?? {}) as Record<string, unknown>,
  }));
}
/** Plan → the JSON that goes on disk. Every plan node, including the containers the plan invented.
*  Structure is written as nested children in sibling order. */
export function graphOf(plan: RestructureResult, name: string, edges: Record<string, unknown>[]): {
  name: string;
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
} {
  const model = buildModel(plan.nodes.map(p => ({ ...p, parent: p.parent ?? undefined })), []);
  return { name, nodes: toPhysical(model).nodes, edges };
}
