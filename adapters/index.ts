/* glassbrain/adapters: open other tools' graph output directly
 *
 *   import { adapt } from 'glassbrain/adapters';
 *   const { sources, profile, adapter } = adapt(files);      // files: {path, text}[]
 *   const model = parseSources(sources, defineProfile({ id: 'x', ...profile }));
 *
 * `adapt` detects the format by content (never the file name); if nothing matches it hands over glassbrain's own `{nodes, edges}` as is.
 * The detection order is the table below: more specific first (UA and Graphify are both nodes + edges; UA also has layers/project).
 */
import type { Adapted, Adapter, InputFile } from './common';
import { graphify } from './graphify';
import { memory } from './memory';
import { obsidian } from './obsidian';
import { understand } from './understand';

export type { Adapted, Adapter, InputFile, PhysicalEdge, PhysicalGraph, PhysicalNode } from './common';
export { convertGraphify } from './graphify';
export { convertUnderstand } from './understand';
export { convertMemory } from './memory';
export { convertObsidian } from './obsidian';

export const ADAPTERS: Adapter[] = [understand, graphify, memory];
/** Markdown folders are their own tier: read as notes only when there is **no** json graph in them. */
export const MARKDOWN = obsidian;

export interface AdaptResult {
  /** What goes to `parseSources`: origin + text (glassbrain's own `{nodes, edges}`). */
  sources: { origin: string; text: string }[];
  /** The profile the adapter suggests (same shape as `_profile.json`); null for native data. */
  profile: Record<string, unknown> | null;
  /** Which adapter was used; null for native data. */
  adapter: Adapter | null;
  /** Data files the chosen format does not read (one format decides the folder; say so instead of dropping them silently). */
  skipped: string[];
}

export function detectAdapter(files: InputFile[]) {
  return ADAPTERS.find(a => a.detect(files))
    ?? (MARKDOWN.detect(files) && !files.some(isNativeGraph) ? MARKDOWN : null);
}

/** A batch of files → sources glassbrain can parse directly. `only` names an adapter id ('native' = no conversion). */
export function adapt(files: InputFile[], only?: string): AdaptResult {
  const pick = only === 'native' ? null
    : only ? [...ADAPTERS, MARKDOWN].find(a => a.id === only)
    : detectAdapter(files);
  if (only && only !== 'native' && !pick) throw new Error(`Unknown format: ${only} (known: native, ${[...ADAPTERS, MARKDOWN].map((a) => a.id).join(', ')})`);
  if (!pick) {
    const json = files.filter((f) => /\.json$/i.test(f.path));
    return {
      sources: json.map((f) => ({ origin: f.path, text: f.text })), profile: null, adapter: null,
      skipped: files.filter((f) => /\.jsonl$/i.test(f.path)).map((f) => f.path),
    };
  }
  const out = pick.convert(files);
  // Containment already became children. A second parent (or a memory relation
  // called "contains") is still evidence and needs an ordinary native edge kind.
  const kinds = new Set(out.sources.flatMap(s => s.graph.edges.map(e => e.kind)));
  if (kinds.has('contains')) {
    let kind = 'also_contains';
    while (kinds.has(kind)) kind = 'external_' + kind;
    for (const s of out.sources) for (const edge of s.graph.edges) {
      if (edge.kind === 'contains') Object.assign(edge, { kind, originalKind: 'contains' });
    }
    const colors = out.profile.edgePalette as Record<string, string> | undefined;
    if (colors?.contains) {
      const { contains, ...others } = colors;
      out.profile = { ...out.profile, edgePalette: { ...others, [kind]: contains } };
    }
  }
  // A json-format adapter reads only the files it recognizes; a markdown folder reads all its notes.
  const skipped = pick === MARKDOWN ? [] : files.filter((f) => /\.jsonl?$/i.test(f.path) && !pick.detect([f])).map((f) => f.path);
  return {
    sources: treeSources(out),
    profile: out.profile,
    adapter: pick,
    skipped,
  };
}

/** Adapters use flat records internally. Emit each complete child list once, so
 * shared folders across notes compose without partial-list unions or lost origins. */
function treeSources(out: Adapted): AdaptResult['sources'] {
  const children = new Map<string, Map<string, number | undefined>>();
  for (const s of out.sources) for (const n of s.graph.nodes) {
    if (!n.parent) continue;
    const kids = children.get(n.parent) ?? new Map();
    kids.set(n.id, typeof n.order === 'number' ? n.order : undefined);
    children.set(n.parent, kids);
  }
  // Several external trees share a neutral root. Its child references leave
  // every original declaration in its own source file.
  const nodes = out.sources.flatMap(s => s.graph.nodes);
  const ids = new Set(nodes.map(n => n.id));
  const placed = new Set(nodes.flatMap(n => n.parent ? [n.id] : []));
  const roots = [...ids].filter(id => !placed.has(id));
  const sources = out.sources.map(s => ({ ...s.graph }));
  if (roots.length > 1) {
    for (const s of sources) for (const e of s.edges) { ids.add(e.source); ids.add(e.target); }
    let id = 'root';
    for (let suffix = 2; ids.has(id); suffix++) id = 'root-' + suffix;
    sources[0].nodes = [{ id, label: 'Overview' }, ...sources[0].nodes];
    children.set(id, new Map(roots.map((child, index) => [child, index + 1])));
  }
  const written = new Set<string>();
  return sources.map((graph, i) => ({ origin: out.sources[i].origin, text: JSON.stringify({ ...graph,
    nodes: graph.nodes.map(n => {
      const { parent: _parent, order: _order, layer: _layer, ...fields } = n;
      const kids = children.get(n.id);
      if (!kids || written.has(n.id)) return fields;
      written.add(n.id);
      return { ...fields, ...(fields.unordered === undefined && [...kids.values()].every(v => v === undefined) ? { unordered: true } : {}),
        children: [...kids].sort((a,b) => (a[1] ?? Infinity) - (b[1] ?? Infinity)).map(([id]) => ({ id })) };
    }),
  }) }));
}

const isNativeGraph = (f: InputFile) => {
  if (!/\.json$/i.test(f.path)) return false;
  try { const d = JSON.parse(f.text); return !!d && typeof d === 'object' && ('nodes' in d || 'edges' in d); } catch { return false; }
};
