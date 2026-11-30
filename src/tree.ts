/** Native ordered tree fragments. Collect facts by id before materializing a forest. */
import type { GraphModel, GraphNode, GraphSlice, NodeDeclaration } from './model';

const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const ref = (x: unknown) => typeof x === 'string' || typeof x === 'number' ? String(x) : undefined;
export const stableJson = (x: unknown): string => JSON.stringify(x, function (_key, value) {
  return object(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value;
});

export function treeDeclarations(raw: unknown, origin: string): Pick<GraphSlice, 'declarations' | 'rootIds' | 'error'> {
  const declarations: NodeDeclaration[] = [];
  const rootIds: string[] = [];
  const problems: string[] = [];
  const stack = (Array.isArray(raw) ? raw : []).map((node, i) => ({ node, path: `nodes[${i}]`, top: true })).reverse();
  if (raw !== undefined && !Array.isArray(raw)) problems.push('nodes must be an array');
  while (stack.length) {
    const { node, path, top } = stack.pop()!;
    if (!object(node) || ref(node.id) === undefined) { problems.push(`${path}: expected a node with id`); continue; }
    const id = ref(node.id)!;
    if (!id.trim()) problems.push(`${path}.id: expected a non-empty identity`);
    if (top) rootIds.push(id);
    const { children, ...fields } = node;
    if ('parent' in node || 'order' in node) problems.push(`${path}: parent/order are not supported; nest nodes in children`);
    if ('unordered' in node && typeof node.unordered !== 'boolean') problems.push(`${path}.unordered must be a boolean`);
    const declaration: NodeDeclaration = { id, fields: { ...fields, id }, path: `${origin}:${path}` };
    if ('children' in node) {
      if (!Array.isArray(children)) problems.push(`${path}.children must be an array`);
      else {
        declaration.children = children.filter(object).map(n => ref(n.id)).filter((id): id is string => id !== undefined);
        for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], path: `${path}.children[${i}]`, top: false });
      }
    }
    declarations.push(declaration);
  }
  return { declarations, rootIds, ...(problems.length ? { error: problems.slice(0, 20).join('; ') } : {}) };
}

/** Own fields only: descendants must never be copied into an ancestor's diff payload. */
function treeNode(id: string, fields: NodeDeclaration['fields']): GraphNode {
  return {
    id, label: String(fields.label ?? fields.name ?? id),
    ...(typeof fields.kind === 'string' ? { kind: fields.kind } : {}),
    data: fields,
  };
}

export function treeNodes(declarations: NodeDeclaration[] = []): GraphNode[] {
  const placements = new Map<string, { parent: string; order: number }>();
  for (const d of declarations) d.children?.forEach((id, i) => placements.set(id, { parent: d.id, order: i + 1 }));
  return declarations.map(({ id, fields }) => ({ ...treeNode(id, fields), ...placements.get(id) }));
}

export function composeTrees(input: GraphSlice[]): Pick<GraphModel, 'nodes' | 'edges' | 'errors'> {
  // Source names break ties between independent roots; within one source written order is preserved.
  const slices = [...input].sort((a, b) => a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0);
  const errors: GraphModel['errors'] = [];
  const records = new Map<string, { fields: Record<string, unknown>; children?: string[]; locations: Map<string, string>; origins: string[] }>();
  const roots: string[] = [];
  for (const slice of slices) {
    if (slice.error) errors.push({ origin: slice.origin, code: 'schema', message: slice.error });
    if (!slice.declarations && slice.nodes.length) {
      errors.push({ origin: slice.origin, code: 'schema', message: 'Cannot compose flat runtime slices with native children fragments.' });
      continue;
    }
    roots.push(...slice.rootIds ?? []);
    for (const d of slice.declarations ?? []) {
      let r = records.get(d.id);
      if (!r) { r = { fields: Object.create(null), locations: new Map(), origins: [] }; records.set(d.id, r); }
      if (!r.origins.includes(slice.origin)) r.origins.push(slice.origin);
      for (const [field, value] of [...Object.entries(d.fields), ...(d.children === undefined ? [] : [['children', d.children] as const])]) {
        const previous = field === 'children' ? r.children : r.fields[field];
        if (r.locations.has(field) && stableJson(previous) !== stableJson(value)) {
          errors.push({ origin: slice.origin, node: d.id, code: field === 'children' ? 'children-conflict' : 'field-conflict',
            message: `"${d.id}".${field}: ${r.locations.get(field)} = ${stableJson(previous)} conflicts with ${d.path} = ${stableJson(value)}.` });
        } else if (!r.locations.has(field)) {
          if (field === 'children') r.children = value as string[];
          else r.fields[field] = value;
          r.locations.set(field, d.path);
        }
      }
    }
  }
  const parents = new Map<string, string>();
  const positions = new Map<string, number>();
  for (const [id, r] of records) {
    const seen = new Set<string>();
    for (const [i, child] of (r.children ?? []).entries()) {
      if (seen.has(child)) errors.push({ origin: r.origins[0], node: id, code: 'children-conflict', message: `${r.locations.get('children')}: "${child}" occurs twice in children of "${id}".` });
      seen.add(child);
      const old = parents.get(child);
      if (old !== undefined && old !== id) {
        errors.push({ origin: r.origins[0], node: child, code: 'parent-error', message: `"${child}" has two parents: "${old}" (${records.get(old)!.locations.get('children')}) and "${id}" (${r.locations.get('children')}). Keep one placement.` });
      } else { parents.set(child, id); positions.set(child, i + 1); }
    }
  }
  const done = new Set<string>();
  for (const id of records.keys()) {
    const chain: string[] = [], at = new Map<string, number>();
    let cur: string | undefined = id;
    while (cur !== undefined && !done.has(cur)) {
      if (at.has(cur)) {
        const loop = [...chain.slice(at.get(cur)), cur];
        errors.push({ origin: records.get(cur)!.origins[0], node: cur, code: 'parent-error', message: `parent cycle: ${loop.join(' → ')}. Remove one children placement.` });
        // Keep the diagnostic model traversable; errors prohibit serialization/export.
        parents.delete(cur); positions.delete(cur); break;
      }
      at.set(cur, chain.length); chain.push(cur); cur = parents.get(cur);
    }
    chain.forEach(x => done.add(x));
  }
  const orderedRoots = [...new Set([...roots, ...records.keys()])].filter(id => !parents.has(id));
  const ordered: string[] = [], visited = new Set<string>(), stack = [...orderedRoots].reverse();
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id) || !records.has(id)) continue;
    visited.add(id); ordered.push(id);
    const kids = records.get(id)!.children ?? [];
    for (let i = kids.length - 1; i >= 0; i--) if (parents.get(kids[i]) === id) stack.push(kids[i]);
  }
  const rootRanks = new Map(orderedRoots.map((id,i) => [id,i+1]));
  const nodes = ordered.map(id => {
    const r = records.get(id)!;
    return { ...treeNode(id, r.fields), parent: parents.get(id), order: positions.get(id) ?? rootRanks.get(id), origin: r.origins[0], origins: r.origins };
  });
  return { nodes, edges: slices.flatMap(s => s.edges), errors };
}

/** Root placement is decided after fragments across the pass have composed by id. */
export function multipleRoots(nodes: Iterable<GraphNode>): string[] {
  const roots = Array.from(nodes).filter(n => !n.parent).map(n => n.id);
  return roots.length > 1 ? roots : [];
}

export function rootError(roots: string[]) {
  return `Expected one root, found ${roots.length}: ${roots.join(', ')}.`;
}

export const physicalEdges = (edges: GraphModel['edges']) => edges.map(e => Object.fromEntries(
  Object.entries({ ...e.data, source: e.source, target: e.target, kind: e.kind, label: e.label, weight: e.weight })
    .filter(([, value]) => value !== undefined)
));

/** Complete snapshots only. Never export a conflict's diagnostic first value as accepted knowledge. */
export function serializeTree(model: GraphModel): { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] } {
  if (model.errors.length || model.duplicateIds?.length) throw new Error('Cannot export a graph with unresolved input conflicts');
  const extraRoots = multipleRoots(model.nodes);
  if (extraRoots.length) throw new Error(rootError(extraRoots));
  const records = new Map<string, Record<string, unknown>>();
  const groups = new Map<string | undefined, GraphNode[]>();
  for (const n of model.nodes) {
    if (records.has(n.id)) throw new Error(`Duplicate id: ${n.id}`);
    if (n.parent && !model.index.has(n.parent)) throw new Error(`Missing parent: ${n.parent}`);
    const { parent: _parent, order: _order, layer: _layer, children: _children, ...data } = n.data ?? {};
    records.set(n.id, Object.fromEntries(Object.entries({ ...data, id: n.id, label: n.label, kind: n.kind }).filter(([, v]) => v !== undefined)));
    const group = groups.get(n.parent) ?? []; group.push(n); groups.set(n.parent, group);
  }
  for (const list of groups.values()) list.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
  const roots = groups.get(undefined) ?? [];
  const visited = new Set<string>(), stack = [...roots];
  while (stack.length) {
    const n = stack.pop()!;
    if (visited.has(n.id)) throw new Error(`Parent cycle: ${n.id}`);
    visited.add(n.id);
    const kids = groups.get(n.id);
    if (kids?.length) {
      const record = records.get(n.id)!;
      // Preserve unordered runtime groups when crossing into the native tree format.
      if (!('unordered' in record) && kids.every(k => k.order === undefined)) record.unordered = true;
      record.children = kids.map(k => records.get(k.id)!); stack.push(...kids);
    }
  }
  if (visited.size !== model.nodes.length) throw new Error('Parent cycle: no rooted forest can be exported');
  for (const e of model.edges) if (!records.has(e.source) || !records.has(e.target)) throw new Error(`Dangling edge: ${e.source} → ${e.target}`);
  return {
    nodes: roots.map(n => records.get(n.id)!),
    edges: physicalEdges(model.edges),
  };
}
