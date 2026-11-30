import { indexModel, type GraphModel } from '../model';
import { childrenMap, deriveLayers, orderedChildren } from '../layers';

/* Structural evidence, not a semantic correctness score.
* The recursive kernel retains kind-labelled branching and normalized child mixtures.
* K(a,b) = [kind(a)=kind(b)] * (1/2 + C(a,b)/2), where C is the cosine
* between the mean child embeddings (empty/empty=1, empty/nonempty=0).
* Repetition changes mass, not the identity of a schema. Cardinality is reported
* separately and contributes at most 0.15 to distance. Recursive comparisons
* stop at depth 16; no uniform error bound is claimed. No label, id, description, order or relation is used as meaning.
* Local evidence = stddev(pair distances)/soft template support.
* Equal distances are regular, not proof of correctness. Pairs are unassessed.
* Support counts nearby, independent, fully typed forks (at least 3 children).
* The lint threshold is applied by the bad-structure check.
*/
export interface Kinded {
  id: string;
  kind?: string;
  parent?: string | null;
}
interface Shape {
  key: number;
  kind: string | undefined;
  count: number;
  leaves: number;
  pressure: number;
  typed: boolean;
  children: Map<number, number>;
}
export interface BranchEvidence {
  parent: string;
  children: string[];
  pairs: {
    a: string;
    b: string;
    distance: number;
  }[];
  meanDistance: number;
  dispersion: number;
  support: number;
  score: number;
  branchScore: number;
  pressure: number;
  assessed: boolean;
  closest?: {
    a: string;
    b: string;
    distance: number;
  };
}
export interface ShapeAnalysis {
  branches: BranchEvidence[];
  peak: number;
  assessed: number;
  unassessed: number;
  pressureOf(id: string): number;
  subtreeSize(id: string): number;
  distance(a: string, b: string): number;
}
// Each visible entrance costs one; further choices contribute up to two more.
export const entranceCost = (pressure: number) => 1 + 2 * pressure / (1 + pressure);
export const SHAPE_WARN = .20;
export const FANOUT_INFO = 12;
export const FANOUT_WARN = 15;

const rounded = (x: number) => +x.toFixed(6);
export function analyzeShape(nodes: Kinded[]): ShapeAnalysis {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const children = new Map<string, string[]>();
  for (const n of nodes)
    if (n.parent && byId.has(n.parent)) {
      const xs = children.get(n.parent) ?? [];
      xs.push(n.id);
      children.set(n.parent, xs);
    }
  const shapes: Shape[] = [];
  const intern = new Map<string, number>();
  const nodeShape = new Map<string, number>();
  const active = new Set<string>();
  const compile = (id: string): number => {
    const hit = nodeShape.get(id);
    if (hit !== undefined)
      return hit;
    if (active.has(id))
      throw new Error('parent cycle: repair containment before measuring shape');
    active.add(id);
    const hist = new Map<number, number>();
    for (const k of children.get(id) ?? []) {
      const s = compile(k);
      hist.set(s, (hist.get(s) ?? 0) + 1);
    }
    active.delete(id);
    const entries = [...hist].sort((a, b) => a[0] - b[0]);
    const kind = byId.get(id)?.kind;
    const key = JSON.stringify([kind ?? null, entries]);
    let s = intern.get(key);
    if (s === undefined) {
      s = shapes.length;
      intern.set(key, s);
      const count = children.get(id)?.length ?? 0;
      const leaves = entries.reduce((sum, [child, n]) => sum + shapes[child].leaves * n, 0) || 1;
      // Unary wrappers add no choices. Pass their child's pressure to the next fork.
      const pressure = count === 1 ? shapes[entries[0][0]].pressure :
        entries.reduce((sum, [child, n]) => sum + entranceCost(shapes[child].pressure) * n, 0);
      shapes.push({ key: s, kind, leaves, pressure, count, typed: !!kind && [...hist.keys()].every(k => shapes[k].typed), children: hist });
    }
    nodeShape.set(id, s);
    return s;
  };
  // Postorder explicitly: deep valid trees must not overflow the JS call stack.
  const pending = new Map(nodes.map(n => [n.id, (children.get(n.id) ?? []).length]));
  const queue = nodes.filter(n => pending.get(n.id) === 0).map(n => n.id);
  for (let at = 0; at < queue.length; at++) {
    const id = queue[at];
    compile(id);
    const p = byId.get(id)?.parent;
    if (p && pending.has(p)) {
      const left = pending.get(p)! - 1;
      pending.set(p, left);
      if (!left)
        queue.push(p);
    }
  }
  if (nodeShape.size !== byId.size)
    return { branches: [], peak: 0, assessed: 0, unassessed: children.size, pressureOf: () => 0, subtreeSize: () => 0, distance: () => 0 };
  const cache = new Map<string, number>();
  const kernel = (a: number, b: number, depth = 0): number => {
    if (a === b)
      return 1;
    const x = shapes[a], y = shapes[b];
    if (x.kind !== y.kind)
      return 0;
    // Bounded work, not exact deep equivalence. Cosine normalization prevents
    // inferring a global truncation error bound from the outer factor .5 alone.
    if (depth >= 16)
      return 1;
    const key = `${Math.min(a, b)}:${Math.max(a, b)}:${depth}`;
    const hit = cache.get(key);
    if (hit !== undefined)
      return hit;
    const dot = (u: Shape, v: Shape): number => {
      let sum = 0;
      for (const [i, ni] of u.children)
        for (const [j, nj] of v.children)
          sum += ni * nj * kernel(i, j, depth + 1);
      return sum / (u.count * v.count);
    };
    const c = !x.count && !y.count ? 1 : !x.count || !y.count ? 0 : dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y));
    const k = Math.min(1, .5 + .5 * c);
    cache.set(key, k);
    return k;
  };
  // A separate bounded quantity channel: mean log fanout at each relative depth.
  // Weight 2^(-depth-1) prevents distant quantities dominating the local schema.
  const quantityCache = new Map<number, number[]>();
  const quantities = (id: number): number[] => {
    const hit = quantityCache.get(id);
    if (hit)
      return hit;
    const out: number[] = [];
    let level = new Map([[id, 1]]);
    for (let d = 0; d < 16; d++) {
      let total = 0, sum = 0;
      const next = new Map<number, number>();
      for (const [s, n] of level) {
        total += n;
        sum += n * Math.log2(1 + shapes[s].count);
        for (const [c, k] of shapes[s].children)
          next.set(c, (next.get(c) ?? 0) + n * k);
      }
      out.push(total ? sum / total : 0);
      level = next;
    }
    quantityCache.set(id, out);
    return out;
  };
  const distanceCache = new Map<string, number>();
  const shapeDistance = (i: number, j: number): number => {
    if (i === j)
      return 0;
    const key = `${Math.min(i, j)}:${Math.max(i, j)}`;
    const hit = distanceCache.get(key);
    if (hit !== undefined)
      return hit;
    const x = quantities(i), y = quantities(j);
    let size = 0;
    for (let d = 0; d < 16; d++)
      size += 2 ** (-d - 1) * (1 - Math.exp(-Math.abs(x[d] - y[d])));
    const value = .85 * Math.sqrt(Math.max(0, 1 - kernel(i, j))) + .15 * size;
    // Different root kinds have a constant structural term; do not retain a quadratic cache of leaf pairs.
    if (shapes[i].count || shapes[j].count)
      distanceCache.set(key, value);
    return value;
  };
  const distance = (a: string, b: string): number => {
    const i = nodeShape.get(a), j = nodeShape.get(b);
    return i === undefined || j === undefined ? 0 : shapeDistance(i, j);
  };
  // DFS intervals distinguish independent repetitions from ancestors/descendants.
  const enter = new Map<string, number>(), leave = new Map<string, number>();
  let tick = 0;
  const stack: [string, boolean][] = nodes.filter(n => !n.parent || !byId.has(n.parent)).map(n => [n.id, false]);
  while (stack.length) {
    const [id, done] = stack.pop()!;
    if (done) { leave.set(id, tick++); continue; }
    enter.set(id, tick++); stack.push([id, true]);
    for (const child of children.get(id) ?? []) stack.push([child, false]);
  }
  // Each node in a subtree contributes one entry and one exit.
  const subtreeSize = (id: string) => (leave.get(id)! - enter.get(id)! + 1) / 2;
  const contains = (a: string, b: string) => enter.get(a)! <= enter.get(b)! && leave.get(a)! >= leave.get(b)!;
  const forks = [...children.keys()].filter(id => {
    const shape = shapes[nodeShape.get(id)!];
    return shape.count >= 3 && shape.typed;
  });
  const templateSupport = (id: string): number => {
    const own = nodeShape.get(id)!;
    if (!shapes[own].typed || shapes[own].count < 3) return 1;
    let support = 1;
    for (const other of forks) {
      if (contains(id, other) || contains(other, id)) continue;
      const candidate = nodeShape.get(other)!;
      if (shapes[own].kind !== shapes[candidate].kind) continue;
      // Compact continuous support: arbitrarily many distant forks cannot wash
      // away a finding. The .12 neighborhood remains an alpha heuristic.
      const near = Math.max(0, 1 - (shapeDistance(own, candidate) / .12) ** 2);
      support += near * near;
    }
    return support;
  };
  const branches: BranchEvidence[] = [];
  for (const [parent, kids] of children) {
    // Aggregate identical shapes: all pair moments are exact without N² duplicate work.
    const groups = new Map<number, string[]>();
    for (const id of kids) {
      const s = nodeShape.get(id)!;
      const xs = groups.get(s) ?? [];
      xs.push(id);
      groups.set(s, xs);
    }
    const gs = [...groups.values()];
    let sum = 0, sq = 0;
    // Moments of pair distances weighted by 1 - 1/(leavesA * leavesB).
    // Keep the original mean and pair count, including same-shape pairs at distance zero.
    let weight = 0, weightedSum = 0, weightedSq = 0;
    const leafCounts = gs.map(group => shapes[nodeShape.get(group[0])!].leaves);
    const low: BranchEvidence['pairs'] = [], high: BranchEvidence['pairs'] = [];
    const keep = (p: BranchEvidence['pairs'][number]) => {
      if (low.length < 6 || p.distance < low[low.length - 1].distance) {
        low.push(p);
        low.sort((a, b) => a.distance - b.distance);
        if (low.length > 6)
          low.pop();
      }
      if (high.length < 6 || p.distance > high[0].distance) {
        high.push(p);
        high.sort((a, b) => a.distance - b.distance);
        if (high.length > 6)
          high.shift();
      }
    };
    for (let i = 0; i < gs.length; i++) {
      weight += gs[i].length * (gs[i].length - 1) / 2 * (1 - 1 / leafCounts[i] ** 2);
      if (gs[i].length > 1)
        keep({ a: gs[i][0], b: gs[i][1], distance: 0 });
      for (let j = i + 1; j < gs.length; j++) {
        const d = distance(gs[i][0], gs[j][0]), count = gs[i].length * gs[j].length;
        sum += count * d;
        sq += count * d * d;
        const branching = count * (1 - 1 / (leafCounts[i] * leafCounts[j]));
        weight += branching;
        weightedSum += branching * d;
        weightedSq += branching * d * d;
        keep({ a: gs[i][0], b: gs[j][0], distance: rounded(d) });
      }
    }
    const total = kids.length * (kids.length - 1) / 2, mean = total ? sum / total : 0;
    const dispersion = Math.sqrt(Math.max(0, (total ? sq / total : 0) - mean * mean));
    const branchDispersion = total ? Math.sqrt(Math.max(0, (weightedSq - 2 * mean * weightedSum + mean * mean * weight) / total)) : 0;
    const support = templateSupport(parent);
    const pairs = [...new Map([...low, ...high].map(p => [`${p.a}\0${p.b}`, p])).values()];
    pairs.sort((a, b) => a.distance - b.distance || a.a.localeCompare(b.a) || a.b.localeCompare(b.b));
    const assessed = kids.length >= 3 && shapes[nodeShape.get(parent)!].typed;
    branches.push({ parent, children: kids, meanDistance: rounded(mean), dispersion: rounded(dispersion), support: rounded(support),
      pressure: shapes[nodeShape.get(parent)!].pressure, branchScore: assessed ? rounded(branchDispersion / support) : 0,
      score: assessed ? rounded(dispersion / support) : 0, assessed, closest: pairs[0], pairs: pairs.length > 12 ? [...pairs.slice(0, 6), ...pairs.slice(-6)] : pairs });
  }
  return { branches, pressureOf: id => shapes[nodeShape.get(id)!].pressure, peak: Math.max(0, ...branches.map(b => b.score)), assessed: branches.filter(b => b.assessed).length,
    unassessed: branches.filter(b => !b.assessed).length, subtreeSize, distance };
}

/** Shape of the graph as a reader meets it: what the summary line and `tree` both report. */
export function structureOf(model: GraphModel): { nodes: number; edges: number; roots: number; depth: number; parented: number; layers: number; regularity: number; shape: { peak: number; assessed: number; unassessed: number; branches: ReturnType<typeof analyzeShape>['branches'] }; ordered: boolean } {
  const index = indexModel(model);
  let depth = 0;
  let parented = 0;
  for (const n of model.nodes) {
    if (n.parent && model.index.has(n.parent)) parented++;
    depth = Math.max(depth, index.depthOf(n.id));
  }
  const children = childrenMap(model);

  const roots = model.nodes.filter(n => !n.parent);
  const derived = deriveLayers(model);
  let analysis: ReturnType<typeof analyzeShape>;
  try { analysis = analyzeShape(model.nodes); } catch { analysis = analyzeShape([]); }
  return {
    nodes: model.nodes.length,
    edges: model.edges.length,
    roots: roots.length,
    depth,
    parented,
    layers: derived.layers.length,
    regularity: +(1-analysis.peak).toFixed(3),
    shape: { peak: analysis.peak, assessed: analysis.assessed, unassessed: analysis.unassessed, branches: analysis.branches },
    ordered: (roots.length > 1 && roots.every(n => n.order != null))
      || [...children.keys()].some(id => orderedChildren(children, id, model.index.get(id)?.data?.unordered === true) !== null),
  };
}
