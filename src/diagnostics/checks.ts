import type { FactsByCode, FindingCode, PaletteTarget } from './findings';
import { shellArg } from '../shell';
import { multipleRoots, rootError, stableJson } from '../tree';
import type { GraphModel, GraphNode, GraphEdge } from '../model';
import type { GraphProfile } from '../profile';
import type { DerivedLayers } from '../layers';
import { kindHeading, kindDistribution } from './kinds';
import { FANOUT_INFO, FANOUT_WARN, SHAPE_WARN, type ShapeAnalysis } from './shape';

// Compact messages remain part of the per-finding JSON API. Markdown uses the measured facts.
const names = (xs: string[]) => xs.slice(0, 4).join(', ') + (xs.length > 4 ? ' and ' + (xs.length - 4) + ' more' : '');

/** What a rule reports: the context-dependent part. Code and where come from the rule and the caller. */
export type Check<K extends FindingCode = FindingCode> = (context: Context) => Issue<K>[];

export interface Issue<K extends FindingCode = FindingCode> {
  facts?: K extends keyof FactsByCode ? FactsByCode[K] : never;
  level?: 'info' | 'warn';
  where?: string;
  message: string;
  fix?: string;
  node?: string;
}

export interface Context {
  shape(): ShapeAnalysis;
  paletteTarget?: PaletteTarget;
  prefix: string;
  model: GraphModel;
  profile: GraphProfile;
  index: Map<string, GraphNode>;
  /** Real children only: a parent that does not exist is a broken reference, not a container. */
  children: Map<string, GraphNode[]>;
  /** Derived from `order`; empty when the graph has no ordered run at the top of a single root. */
  layers: DerivedLayers;
  labelOf(id: string): string;
}

/* ── errors ─────────────────────────────────────────────────────────────── */

export const singleRoot: Check<'multiple-roots'> = ({ model }) => {
  const roots = multipleRoots(model.nodes);
  return roots.length ? [{ facts: { roots }, message: rootError(roots), fix: 'Place each extra root under its intended parent in children.' }] : [];
};

/** A field put under `data` is kept as an opaque field and never read as structure: the silent way to write
 *  `parent` and see nothing happen. Only the top level is read, so say so where it was written. */
export const misplacedField: Check<'schema'> = ({ model }) => {
  const reserved = ['id', 'label', 'kind', 'children', 'description'];
  const out: Issue<'schema'>[] = [];
  for (const n of model.nodes) {
    const nested = n.data?.data;
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue;
    const found = reserved.filter((k) => k in (nested as Record<string, unknown>));
    if (!found.length) continue;
    out.push({
      node: n.id,
      where: n.origins?.length === 1 ? n.origin : undefined,
      facts: { fields: found },
      message: `"${n.id}" keeps ${found.map((k) => `"${k}"`).join(', ')} under "data"; only top-level fields are read`,
      fix: `move ${found.length > 1 ? 'them' : 'it'} up one level, next to "id":\n  - { "id": "${n.id}", "data": { ${found.map((k) => `"${k}": …`).join(', ')} } }\n  + { "id": "${n.id}", ${found.map((k) => `"${k}": …`).join(', ')} }`,
    });
  }
  return out;
};

/** `layer` was data in 0.1 and is derived from children now. Saying only "unknown field" would let a model keep it. */
export const layerField: Check<'schema'> = ({ model }) => model.nodes
  .filter((n) => n.data && typeof n.data === 'object' && 'layer' in (n.data as object))
  .map((n) => ({
    node: n.id,
    facts: { retired: 'layer' },
    message: `"${n.id}" still carries "layer": layers are not written any more, they come from children`,
    fix: `delete "layer" and put the node in its container's children array.`,
  }));

export const unknownParent: Check<'parent-error'> = ({ model, index }) => model.nodes
  .filter((n) => n.parent && !index.has(n.parent))
  .map((n) => ({
    node: n.id,
    facts: { parent: n.parent! },
    message: `"${n.id}" sits inside "${n.parent}", which does not exist`,
    fix: `add the missing container "${n.parent}" and nest "${n.id}" in its children, or move "${n.id}" to nodes.`,
  }));

export const parentCycle: Check<'parent-error'> = ({ model, index }) => {
  const out: Issue<'parent-error'>[] = [];
  const done = new Set<string>();
  for (const start of model.nodes) {
    if (done.has(start.id)) continue;
    const path: string[] = [];
    const at = new Map<string, number>();
    let cur: string | undefined = start.id;
    while (cur && !done.has(cur)) {
      const seen = at.get(cur);
      if (seen !== undefined) {
        const loop = path.slice(seen);
        loop.forEach((id) => done.add(id));
        out.push({
          node: cur,
          facts: { cycle: [...loop, cur] },
          message: `parent cycle: ${[...loop, cur].join(' → ')}`,
          fix: `remove one children placement in this cycle; a node cannot contain itself.`,
        });
        break;
      }
      at.set(cur, path.length);
      path.push(cur);
      const parent: string | undefined = index.get(cur)?.parent;
      cur = parent && index.has(parent) ? parent : undefined;
    }
    for (const id of path) done.add(id);
  }
  return out;
};

/** Containment is expressed by children, never by a redundant semantic edge. */
export const reservedContains: Check<'parent-error'> = ({ model }) => model.edges.some(e => e.kind === 'contains') ? [{
  facts: { reserved: 'contains' },
  message: 'edge kind "contains" is reserved for the parent structure',
  fix: 'express containment with a children array and remove the redundant edge. If this is another relationship, give its kind a distinct name and update edgePalette.',
}] : [];

export const conflictingDefinition: Check<'duplicate-id'> = ({ model, index }) => (model.duplicateIds ?? [])
  .map((id) => ({
    node: id,
    facts: { origins: index.get(id)?.origins ?? [] },
    message: `"${id}" is defined differently in ${names(index.get(id)?.origins ?? [])}; the first one is kept, the rest is dropped silently`,
    fix: `one id is one thing. Either make the copies identical, or give one a new id and point its edges at that:\n  ${names(index.get(id)?.origins ?? [])} — keep one definition of "${id}", or rename the other to "${id}-2" and update every edge that meant it.`,
  }));

export const danglingEdge: Check<'dangling-edge'> = ({ model, index }) => {
  const out: Issue<'dangling-edge'>[] = [];
  for (const e of model.edges) {
    const missing = [...new Set([e.source, e.target].filter(id => !index.has(id)))];
    if (!missing.length) continue;
    out.push({
      where: e.origin,
      facts: { source: e.source, target: e.target, kind: e.kind, missing },
      message: `${e.source} → ${e.target}: missing ${missing.join(', ')}`,
      fix: 'Add the missing node or correct the endpoint ID.',
    });
  }
  return out;
};

/* ── warnings ───────────────────────────────────────────────────────────── */

/** A relation written twice is not broken (edges from two files merge, and the same relation may be said twice);
 *  it is just drawn once, which silently disagrees with what the files say. */
export function duplicateEdges(model: GraphModel, prefix = '') {
  const copies = new Map<string, GraphEdge[]>();
  for (const e of model.edges) {
    const key = JSON.stringify([e.source, e.target, e.kind ?? '']);
    const group = copies.get(key);
    if (group) group.push(e);
    else copies.set(key, [e]);
  }
  const out: (Issue & { facts: FactsByCode['duplicate-edge'] })[] = [];
  for (const edges of copies.values()) {
    if (edges.length < 2) continue;
    const {source, target, kind} = edges[0];
    const files = [...new Set(edges.flatMap(e => e.origin ? [prefix + e.origin] : []))].sort();
    // Compare original fields, including arbitrary edge attributes, in a stable key order.
    const records = edges.map(e => ({ ...e.data, ...(e.label !== undefined ? {label:e.label} : {}), ...(e.weight !== undefined ? {weight:e.weight} : {}) }) as Record<string, unknown>);
    const differences = [...new Set(records.flatMap(Object.keys))].flatMap(field => {
      const copies = records.map((r, i) => ({
        file: edges[i].origin ? prefix + edges[i].origin : undefined,
        value: Object.hasOwn(r, field) ? stableJson(r[field]) : undefined,
      }));
      return new Set(copies.map(c => c.value)).size > 1 ? [{field, copies}] : [];
    });
    const differing = differences.length > 0;
    out.push({
      facts: { source, target, kind, count: edges.length, files, differing, ...(differing ? { differences } : {}) },
      message: `${source} → ${target}${kind ? ` (${kind})` : ''} appears ${edges.length} times`,
      fix: differing ? 'Compare differing attributes before merging.' : 'Remove identical copies.',
    });
  }
  return out;
}

export const duplicateEdge: Check<'duplicate-edge'> = ({ model, prefix }) => duplicateEdges(model, prefix);

/* ── structural relationship evidence ────────────────── */

export const unevenBranches: Check<'bad-structure'> = ({ shape }) => shape().branches.filter(b => b.score >= SHAPE_WARN)
  .sort((a,b)=>b.score-a.score).map(b=>({
    node:b.parent, level: b.branchScore >= SHAPE_WARN ? 'warn' : 'info',
    facts: { closest: b.closest, score: b.score, branchScore: b.branchScore },
    message: `Sibling branches under "${b.parent}" differ in shape.`,
    fix: `Inspect ${b.closest?.a} and ${b.closest?.b} with glassbrain tree <path> --path ${shellArg(b.parent)}. Group them only if they share a subject.`,
  }));

export const tooManyChildren: Check<'too-many-children'> = ({ shape, labelOf, layers }) =>
  shape().branches.filter(b => b.children.length > 1 && b.pressure > FANOUT_INFO)
    .sort((a, b) => b.pressure - a.pressure).map(b => ({
      node: b.parent, level: b.pressure > FANOUT_WARN ? 'warn' : 'info',
      facts: { count: b.children.length, layers: layers.anchor === b.parent, pressure: b.pressure },
      message: `"${labelOf(b.parent)}" has ${b.children.length} direct children (branch pressure ${b.pressure.toFixed(1)}).`,
      fix: 'Keep natural collections together. Group related branches when a new level helps navigation.',
    }));

/** A kind without a colour is not a kind: it is drawn as skeleton, and the legend used to hide it entirely.
 *  The page cannot tell 46 kinds apart if none of them has a colour, so the CLI says so before a page is written. */
export const uncoloredKind: Check<'uncolored-kind'> = ({ model, profile, paletteTarget }) => {
  const used = [...new Set(model.nodes.map((n) => n.kind).filter((k): k is string => !!k))];
  const missing = used.filter((k) => !Object.hasOwn(profile.nodePalette, k));
  if (!missing.length) return [];
  return [{
    facts: { kinds: missing, target: paletteTarget },
    message: `${missing.length} uncolored node kinds: ${names(missing)}`,
    fix: `Add a distinct color for each missing kind in ${paletteTarget?.file ?? '_profile.json'} under ${paletteTarget?.field ?? 'nodePalette'}.`,
  }];
};

/** A single distribution rule for both vocabularies; no penalties for individual rare kinds. */
export const fragmentedKinds: Check<'fragmented-kinds'> = ({ model }) => (['node', 'edge'] as const).flatMap(space => {
  const d = kindDistribution(space === 'node' ? model.nodes : model.edges);
  return d.reason ? [{
    level: d.level, facts: { space, kinds: d.sizes.map(row => row.kind), fragmentation: d.fragmentation },
    message: `${kindHeading(space, d)}; ${d.typed} typed ${space}s`,
    fix: 'Merge synonyms and keep distinct meanings.',
  }] : [];
});

/** Nodes with nothing written under them: the panel opens empty. Containers are not counted (a group may have no overview). */
export const missingLeafDescriptions: Check<'missing-leaf-descriptions'> = ({ model, children }) => {
  const leaves = model.nodes.filter((n) => !children.has(n.id));
  if (leaves.length < 20) return [];
  const missing = leaves.filter(n => !(typeof n.data?.description === 'string' && n.data.description.trim())).map(n => n.id);
  if (missing.length <= leaves.length / 2) return [];
  return [{
    facts: { leaves: missing },
    message: `${missing.length} of ${leaves.length} leaves have no description`,
    fix: 'Add a sentence explaining each listed leaf.',
  }];
};

export const MIN_COLOR_DISTANCE = 10;

/** Colors that land on top of each other read as one kind. Measured as CIE76 distance in Lab, which is what the eye does;
 *  entropy was only a proxy and failed both ways (four good colors, six bad ones). */
export const similarColors: Check<'similar-colors'> = ({ profile, paletteTarget }) => {
  const colors = Object.entries(profile.nodePalette).map(([kind, hex]) => ({ kind, lab: hexLab(hex) }));
  const usable = colors.filter((c): c is { kind: string; lab: [number, number, number] } => c.lab !== null);
  if (usable.length < 6) return [];
  let worst = { a: '', b: '', d: Infinity };
  for (let i = 0; i < usable.length; i++) {
    for (let j = i + 1; j < usable.length; j++) {
      const d = deltaE(usable[i].lab, usable[j].lab);
      if (d < worst.d) worst = { a: usable[i].kind, b: usable[j].kind, d };
    }
  }
  if (worst.d >= MIN_COLOR_DISTANCE) return [];
  return [{
    facts: { kinds: [worst.a, worst.b], target: paletteTarget },
    message: `"${worst.a}" and "${worst.b}" are ${worst.d.toFixed(1)} apart in color (under 10 reads as the same kind)`,
    fix: `push them apart in lightness, not just hue:\n  "${worst.a}": darker → e.g. #4338ca\n  "${worst.b}": lighter → e.g. #a5b4fc`,
  }];
};

/** `#rgb` / `#rrggbb` → CIELAB. Anything else (named colors, rgb()) is not judged. */
export function hexLab(value: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const [x, y, z] = [
    (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047,
    r * 0.2126 + g * 0.7152 + b * 0.0722,
    (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883,
  ].map((v) => (v > 0.008856 ? v ** (1 / 3) : 7.787 * v + 16 / 116));
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function deltaE(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export const schemaFields: Check<'schema'> = ctx => [...misplacedField(ctx), ...layerField(ctx)];
export const placements: Check<'parent-error'> = ctx => [...unknownParent(ctx), ...parentCycle(ctx), ...reservedContains(ctx)];
