import type { GraphNode, GraphEdge } from '../model';
import { kindTable } from '../profile';
import { stableJson } from '../tree';
import { groupBy, type Repair } from './findings';
import { hexLab, deltaE, MIN_COLOR_DISTANCE } from './checks';
import { entranceCost, FANOUT_WARN, type BranchEvidence, type ShapeAnalysis } from './shape';
import { remember } from './repair-source';

// Relief is capped at what this parent needs. Every descendant moved pays one extra step.
function siblingRuns(kids: GraphNode[], branch: BranchEvidence, wide: boolean, shape: ShapeAnalysis) {
  const choices: { start: number; width: number; gain: number; merit: number; distance: number }[] = [];
  const excess = branch.pressure - FANOUT_WARN;
  for (let start = 0; start < kids.length; start++) {
    let pressure = 0, moved = 0, distance = 0;
    const maxWidth = wide ? FANOUT_WARN : 2;
    for (let end = start; end < Math.min(kids.length, start + maxWidth); end++) {
      const id = kids[end].id;
      pressure += entranceCost(shape.pressureOf(id));
      if (pressure > FANOUT_WARN && wide) break; // The new group must itself pass lint.
      moved += shape.subtreeSize(id);
      const width = end - start + 1;
      if (width === 1) continue;
      for (let i = start; i < end; i++) distance = Math.max(distance, shape.distance(kids[i].id, id));
      const gain = wide ? pressure - entranceCost(pressure) : branch.meanDistance - distance;
      const merit = (wide ? Math.min(excess, gain) : gain) / moved;
      if (merit > 0) choices.push({start, width, gain, merit, distance});
    }
  }
  choices.sort((a, b) => b.merit - a.merit || a.distance - b.distance || a.start - b.start);
  const lengths = kids.map(() => 1);
  let needed = excess;
  for (const {start, width, gain} of choices) {
    if (lengths.slice(start, start + width).some(length => length !== 1)) continue;
    lengths.fill(0, start, start + width);
    lengths[start] = width;
    needed -= gain;
    if (!wide || needed <= 0) break;
  }
  return lengths.flatMap((length, start) => length ? [kids.slice(start, start + length)] : []);
}

export function joinRoots(nodes: Map<string, GraphNode>, roots: string[], label: string) {
  let id = 'root';
  for (let suffix = 2; nodes.has(id); suffix++) id = 'root-' + suffix;
  nodes.set(id, { id, label: label || 'Overview', data: {} });
  roots.forEach((child, index) => Object.assign(nodes.get(child)!, { parent: id, order: index + 1 }));
  return { id, roots };
}

export function groupChildren(parent: GraphNode, kids: GraphNode[], branch: BranchEvidence, wide: boolean, nodes: Map<string, GraphNode>, shape: ShapeAnalysis) {
  const groups: { id: string; members: string[] }[] = [];
  const runs = siblingRuns(kids, branch, wide, shape);
  for (const [i, run] of runs.entries()) {
    if (run.length === 1) { run[0].order = i + 1; continue; }
    const base = parent.id + '-group-' + (i + 1);
    let id = base;
    for (let j = 2; nodes.has(id); j++) id = base + '-' + j;
    const label = run.map(node => node.label || node.id).join(' & ');
    // Between containers of the same recursive kind, the new level can use
    // that existing container role. Leaf collections get a neutral group.
    const kind = parent.kind && run.every(n => n.kind === parent.kind && shape.subtreeSize(n.id) > 1)
      ? parent.kind : 'group';
    nodes.set(id, {
      id, label, kind, parent: parent.id, order: i + 1,
      data: parent.data?.unordered === true ? { unordered: true } : {}
    });
    run.forEach((n, rank) => { n.parent = id; n.order = rank + 1; });
    groups.push({ id, members: run.map(n => n.id) });
  }
  return groups;
}

type Note = (action: Repair) => void;

export function fillPalette(nodes: Map<string, GraphNode>, settings: Record<string, unknown>, note: Note) {
  const palette = kindTable(settings.nodePalette as Record<string, string> | undefined);
  const wheel = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16'];
  const channels = ['34', '66', '99', 'cc', 'ee'];
  const colors = [...wheel, ...channels.flatMap(r => channels.flatMap(g => channels.map(b => '#' + r + g + b)))];
  const swatches = colors.map(color => ({ color, lab: hexLab(color)! }));
  const used = Object.values(palette).map(hexLab).filter(lab => lab !== null);
  const previousColors = used.length;
  for (const { kind } of nodes.values()) if (kind && !Object.hasOwn(palette, kind)) {
    const ranked = swatches.map(swatch => ({
      ...swatch,
      separation: used.reduce((min, lab) => Math.min(min, deltaE(lab, swatch.lab)), Infinity)
    }));
    const farthest = (choices: typeof ranked) => choices.reduce((a, b) => b.separation > a.separation ? b : a);
    const preferred = farthest(ranked.slice(0, wheel.length));
    const swatch = preferred.separation >= MIN_COLOR_DISTANCE ? preferred : farthest(ranked);
    palette[kind] = swatch.color;
    used.push(swatch.lab);
    note({ code: 'uncolored-kind', kind, color: swatch.color });
  }
  if (used.length > previousColors) settings.nodePalette = palette;
}

export function mergeEdges(edges: GraphEdge[], note: Note) {
  const unique: GraphEdge[] = [];
  for (const copies of groupBy(edges, e => JSON.stringify([e.source, e.target, e.kind ?? ''])).values()) {
    const e = copies[0];
    if (copies.length > 1) {
      const records = copies.map(c => ({ ...c.data, ...(c.label !== undefined && { label: c.label }), ...(c.weight !== undefined && { weight: c.weight }) }));
      const key = new Set(records.map(stableJson)).size > 1 ? remember(e.data!, 'sourceRecords', records) : undefined;
      note({ code: 'duplicate-edge', from: e.source, to: e.target, kind: e.kind, count: copies.length, field: key });
    }
    unique.push(e);
  }
  return unique;
}

export function preserveConflict({ node, evidence }: { node: GraphNode; evidence: string }) {
  const field = remember(node.data!, 'sourceConflict', evidence);
  return { id: node.id, field, evidence };
}

export function repairPlacement(target: { node: GraphNode; evidence: string }): ReturnType<typeof preserveConflict>;
export function repairPlacement(target: { edge: GraphEdge }): { from: string; to: string; key: string };
export function repairPlacement(target: { node: GraphNode; evidence: string } | { edge: GraphEdge }) {
  if ('node' in target) return preserveConflict(target);
  const { edge } = target;
  const key = remember(edge.data!, 'originalKind', edge.kind);
  edge.kind = 'references';
  return { from: edge.source, to: edge.target, key };
}

export function addEndpoint(nodes: Map<string, GraphNode>, id: string) {
  nodes.set(id, { id, label: id, data: {} });
}

export function removeRetiredOptions(settings: Record<string, unknown>, note: Note) {
  for (const key of ['layers', 'singleRoot']) if (Object.hasOwn(settings, key)) {
    delete settings[key];
    note({ code: 'schema', level: 'warn', op: 'remove', id: '_profile.json', key });
  }
}
