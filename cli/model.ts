/* CLI · what happens after reading: build the model, lint, compare (pure functions, run in node and the browser)
 *
 * Only imports pure modules from src (model / profile / diff); no React, no cytoscape.
 */
import type { PaletteTarget } from '../src/diagnostics/findings';
import { diffModels, edgeChangeKind, type GraphDelta } from '../src/diff';
import type { GraphModel } from '../src/model';
import { defineProfile, parseSources, type GraphProfile } from '../src/profile';
import graphSchema from '../schema/graph.schema.json';
import profileSchema from '../schema/profile.schema.json';
import { checkSchema } from './schema-check';
import { checkGraph, type Finding } from './checks';
import type { Loaded, Version } from './load';

/** `_profile.json` JSON → profile (read the same way as the demo: `edgeLabels` merge into kindLabels; `demo` is not a library field). */
export function profileFromJson(id: string, json: Record<string, unknown> | null): GraphProfile {
  if (!json || checkSchema(profileSchema, json, 1).length) return defineProfile({ id });
  // JSON profiles configure presentation. Parser, merge and validation hooks belong to code profiles.
  const fields = Object.fromEntries(Object.entries(json).filter(([key]) => Object.hasOwn(profileSchema.properties, key)));
  const kindLabels = { ...(json.kindLabels as Record<string,string>), ...(json.edgeLabels as Record<string,string>) };
  const appearance = json.appearance as { layerColors?: string[] } | undefined;
  return defineProfile({ id, ...fields, kindLabels, layerColors: appearance?.layerColors });
}

export function profileOf(l: Loaded): GraphProfile {
  return profileFromJson('cli', l.versions.at(-1)?.profile ?? l.profile);
}

/** Only the first view comes from the profile. After opening, the reader owns the canvas switches. */
export function openingView(json: Record<string, unknown> | null) {
  const mode = (json?.appearance as { defaultView?: unknown } | undefined)?.defaultView;
  if (mode === 'flow') return { flow: true, planes: false };
  return { planes: mode === 'layers' };
}

export const modelOf = (v: Version, profile: GraphProfile): GraphModel => parseSources(v.sources, profile);

export type { Finding, Level } from './checks';

const RANK: Record<Finding['level'], number> = { error: 0, warn: 1, info: 2 };

/** Validation: every file against the schema (native format only; other tools' formats are the adapters' job), then the
 *  rules in checks.ts on the merged graph. File-level findings stay here because they are about files (JSON and schema); everything that is true of the graph is a rule. */
export function inspectProfile(json: Record<string, unknown> | null, file = '_profile.json'): Finding[] {
  if (!json) return [];
  const out: Finding[] = checkSchema(profileSchema, json).map(e => ({ level: 'error', code: 'schema', where: file, message: `${e.path}: ${e.message}` }));
  if (typeof json !== 'object' || Array.isArray(json)) return out;
  const retired = ['layers', 'singleRoot'].filter(k => k in json);
  if (retired.length) out.push({ level: 'warn', code: 'schema', where: file,
    message: `${retired.map(k => `"${k}"`).join(' and ')} no longer configure anything: layers come from the ordered children structure`,
    fix: 'Remove the retired keys from the profile.',
  });
  return out;
}

/** Shared by lint and the standalone viewer. Always pass the complete graph, before view filtering. */
export function inspectGraph(model: GraphModel, profile: GraphProfile, sources: { origin: string; text: string }[],
  opts: { where: string; prefix?: string; paletteTarget?: PaletteTarget; quality?: boolean }): Finding[] {
  const out: Finding[] = [];
  const prefix = opts.prefix ?? '';
  const notJson = new Set<string>();
  for (const f of sources) {
    let doc: unknown;
    try { doc = JSON.parse(f.text); } catch (e) {
      notJson.add(f.origin);
      out.push({ level: 'error', code: 'schema', where: prefix + f.origin, message: `not JSON: ${(e as Error).message}` });
      continue;
    }
    if (!doc || typeof doc !== 'object' || (!('nodes' in doc) && !('edges' in doc))) {
      out.push({ level: 'warn', code: 'schema', where: prefix + f.origin, message: 'not a graph (no "nodes" or "edges"), skipped' });
      continue;
    }
    for (const e of checkSchema(graphSchema, doc)) out.push({ level: 'error', code: 'schema', where: prefix + f.origin, message: `${e.path}: ${e.message}` });
  }
  for (const e of model.errors) if (!notJson.has(e.origin)) out.push({ level: 'error', code: e.code ?? 'schema', where: prefix + e.origin, message: e.message, node: e.node });
  out.push(...checkGraph(model, profile, { where: opts.where, prefix, paletteTarget: opts.paletteTarget, quality: opts.quality }));
  if (!model.nodes.length) out.push({ level: 'warn', code: 'schema', where: opts.where, scope: prefix ? 'version' : 'graph', message: 'No nodes found' });
  return out.sort((a, b) => RANK[a.level] - RANK[b.level]);
}

export function lint(loaded: Loaded, selected?: Version): Finding[] {
  const out = selected?.profile ? [] : inspectProfile(loaded.profile, loaded.paletteTarget?.file);
  for (const e of loaded.metaErrors) {
    if (selected && loaded.versions.some(v => v !== selected && e.file.startsWith(v.name + '/'))) continue;
    out.push({level:'error',code:'schema',where:e.file,message:e.message});
  }
  const latest = loaded.raw[loaded.raw.length - 1]?.version;
  for (const { version, files } of loaded.raw) {
    if (selected && version !== selected.name) continue;
    const prefix = loaded.versions.length > 1 ? `${version}/` : '';
    const v = loaded.versions.find(x => x.name === version)!;
    const current = profileFromJson('cli', v.profile ?? loaded.profile);
    if (v.profile) out.push(...inspectProfile(v.profile,prefix + '_profile.json'));
    out.push(...inspectGraph(modelOf(v, current), current,
      files.filter(f => /\.json$/i.test(f.path)).map(f => ({ origin: f.path, text: f.text })),
      { where: prefix || loaded.title, prefix, paletteTarget: v.profile ? {file:prefix+'_profile.json',field:'nodePalette'} : loaded.paletteTarget, quality: version === latest }));
  }
  return out.sort((a, b) => RANK[a.level] - RANK[b.level]);
}

/* ── Compare ─────────────────────────────────────────────────────────────── */

export interface DiffSummary {
  before: string;
  after: string;
  nodes: { added: number; removed: number; changed: number; moved: number; merged: number; kept: number };
  edges: { added: number; removed: number; kept: number; changed?: number };
  changes: { kind: string; id: string; label: string; detail?: string }[];
  edgeChanges: { kind: 'added' | 'removed' | 'changed'; source: string; target: string; relation?: string }[];
}

/** Fields that do not count as "changed" when comparing: `--ignore` plus the profile's `diffIgnore` (given by adapters, e.g. Graphify's community, renumbered
 *  on every rerun, and line numbers that move with the code; without ignoring them thousands of nodes report "changed" and the real changes drown). */
export const ignoreOf = (profile: Record<string, unknown> | null, extra: string[] = []): string[] =>
  [...new Set([...(Array.isArray(profile?.diffIgnore) ? (profile!.diffIgnore as string[]) : []), ...extra])];

export function diff(before: GraphModel, after: GraphModel, labels: { before: string; after: string }, ignore: string[] = []): { delta: GraphDelta; summary: DiffSummary } {
  const delta = diffModels(before, after, { labels, ignore });
  const labelOf = (id: string) => after.index.get(id)?.label ?? before.index.get(id)?.label ?? id;
  const changes = delta.changes.map((c) => ({
    kind: c.kind, id: c.id, label: labelOf(c.id),
    detail: c.kind === 'changed' ? c.fields?.join(', ')
      : c.kind === 'moved' ? `${c.pairId ? labelOf(c.pairId) : '(top)'} → ${after.index.get(c.id)?.parent ? labelOf(after.index.get(c.id)!.parent!) : '(top)'}`
      : c.kind === 'merged' ? `into ${c.pairId ? labelOf(c.pairId) : '?'}` : undefined,
  }));
  const edgeChanges: DiffSummary['edgeChanges'] = [];
  const edges: DiffSummary['edges'] = { added: 0, removed: 0, kept: 0 };
  for (const e of delta.model.edges) {
    const kind = edgeChangeKind(e);
    if (!kind) { edges.kept++; continue; }
    edges[kind] = (edges[kind] ?? 0) + 1;
    edgeChanges.push({ kind, source: e.source, target: e.target, ...(e.kind ? { relation: e.kind } : {}) });
  }
  const c = delta.counts;
  return {
    delta,
    summary: {
      ...labels,
      nodes: { added: c.added, removed: c.removed, changed: c.changed, moved: c.moved, merged: c.merged, kept: c.kept },
      edges,
      changes,
      edgeChanges,
    },
  };
}

/** Text for people (and agents): one line of totals, then the first `limit` items per category. */
export function diffText(s: DiffSummary, labelOf: (id: string) => string, limit = 20): string {
  const L: string[] = [];
  const n = s.nodes;
  L.push(`${s.before} → ${s.after}`);
  if (!s.changes.length && !s.edgeChanges.length) { L.push('No changes.'); return L.join('\n'); }
  L.push(`nodes: +${n.added} −${n.removed} ~${n.changed} changed, ${n.moved} moved${n.merged ? `, ${n.merged} merged` : ''} (${n.kept} unchanged)`);
  const changed = s.edges.changed ? ` ~${s.edges.changed} changed` : '';
  L.push(`edges: +${s.edges.added} −${s.edges.removed}${changed} (${s.edges.kept} unchanged)`);
  const SIGN: Record<string, string> = { added: '+', removed: '−', changed: '~', moved: '↷', merged: '⇉' };
  for (const kind of ['added', 'removed', 'changed', 'moved', 'merged']) {
    const list = s.changes.filter((c) => c.kind === kind);
    if (!list.length) continue;
    L.push('', `${kind} (${list.length})`);
    for (const c of list.slice(0, limit)) L.push(`  ${SIGN[kind]} ${c.label}${c.label !== c.id ? `  [${c.id}]` : ''}${c.detail ? `  — ${c.detail}` : ''}`);
    if (list.length > limit) L.push(`  … ${list.length - limit} more (--all)`);
  }
  for (const kind of ['added', 'removed', 'changed'] as const) {
    const list = s.edgeChanges.filter((e) => e.kind === kind);
    if (!list.length) continue;
    L.push('', `edges ${kind} (${list.length})`);
    for (const e of list.slice(0, limit)) L.push(`  ${SIGN[kind]} ${labelOf(e.source)} → ${labelOf(e.target)}${e.relation ? `  (${e.relation})` : ''}`);
    if (list.length > limit) L.push(`  … ${list.length - limit} more (--all)`);
  }
  return L.join('\n');
}
