import { skeletonEdge, VIRTUAL_ROOT, type BuiltElements, type CyElement } from '../elements';
import { readOrder, childLists, footprintAreaOf, layoutGap } from './order';
import type { Positions } from './planes';

const flowGap = 36;

export interface Family { id: string; kids: string[]; depth: number; vertical: boolean; ordered: boolean }
export interface FlowTree { families: Family[]; roots: string[]; orderedRoots: boolean }
export type Bounds = { x1: number; y1: number; x2: number; y2: number };

export function flowTree(elements: CyElement[]): FlowTree {
  const order = readOrder(elements.filter(el => el.data.id !== VIRTUAL_ROOT));
  if (!order) return { families: [], roots: [], orderedRoots: false };
  const children = childLists(order);
  const top = [...order.nodeIds].filter(id => !order.parentOf.get(id));
  const ranked = order.orderedKids.get('');
  const orderedRoots = !!ranked && ranked.length === top.length;
  const roots = orderedRoots ? ranked : top;
  const families: Family[] = [], stack = roots.map(id => ({ id, depth: 0 })).reverse();
  while (stack.length) {
    const { id, depth } = stack.pop()!;
    const ordered = order.orderedKids.get(id);
    const kids = ordered ?? children.get(id) ?? [];
    families.push({ id, depth, vertical: depth % 2 === 0, kids, ordered: !!ordered });
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ id: kids[i], depth: depth + 1 });
  }
  return { families, roots, orderedRoots };
}

export function include(a: Bounds, b: Bounds, x = 0, y = 0) {
  a.x1 = Math.min(a.x1, b.x1 + x); a.y1 = Math.min(a.y1, b.y1 + y);
  a.x2 = Math.max(a.x2, b.x2 + x); a.y2 = Math.max(a.y2, b.y2 + y);
}

export function glyph(x: number, y: number, r: number): Bounds {
  return { x1: x - r, y1: y - r, x2: x + r, y2: y + r };
}

/** The owner's center sits on the top border. Padding grows the envelope
 * outwards; it never moves a node or changes the entry rail. */
const pad = layoutGap / 3;

function enclose(b: Bounds, headerY: number): Bounds {
  return { x1: b.x1 - pad, y1: Math.min(headerY, b.y1), x2: b.x2 + pad, y2: b.y2 + pad };
}

function fillCrossAxis(child: Bounds, parent: Bounds, vertical: boolean) {
  if (vertical) {
    child.x1 = parent.x1 + pad;
    child.x2 = parent.x2 - pad;
  } else {
    child.y2 = parent.y2 - pad;
  }
}

type Station = { ink: Bounds; entryY: number; opacity: number };
type Frame = { bounds: Bounds; opacity: number };

/** Measure the live subtree from the leaves up, then allocate the cross axis
 * from the roots down. This same calculation follows a moving or fading node.
 * Leaves contribute ink and keep their native glyph; only groups get frames. */
export function flowFrames(tree: FlowTree, station: (id: string) => Station | undefined) {
  const frames = new Map<string, Frame>();
  const footprints = new Map<string, Station>();
  for (let i = tree.families.length - 1; i >= 0; i--) {
    const { id, kids } = tree.families[i], own = station(id);
    if (!own || own.opacity <= 0) continue;
    if (kids.length) {
      const contents = { ...own.ink, y1: own.entryY };
      let childrenOpacity = 0;
      for (const kid of kids) {
        const child = footprints.get(kid);
        if (!child) continue;
        include(contents, child.ink);
        childrenOpacity = Math.max(childrenOpacity, child.opacity);
      }
      if (childrenOpacity > 0) {
        const bounds = enclose(contents, own.entryY);
        frames.set(id, { bounds, opacity: own.opacity * childrenOpacity });
        const ink = { ...own.ink };
        include(ink, bounds);
        footprints.set(id, { ...own, ink });
        continue;
      }
    }
    footprints.set(id, own);
  }

  // A forest is a horizontal row. All other runs receive their parent's
  // inside edge on the cross axis; the allocated space never moves a station.
  let bottom = -Infinity;
  for (const id of tree.roots) bottom = Math.max(bottom, frames.get(id)?.bounds.y2 ?? -Infinity);
  for (const id of tree.roots) {
    const f = frames.get(id);
    if (f) f.bounds.y2 = bottom;
  }
  for (const { id, kids, vertical } of tree.families) {
    const parent = frames.get(id)?.bounds;
    if (!parent) continue;
    for (const kid of kids) {
      const f = frames.get(kid)?.bounds;
      if (f) fillCrossAxis(f, parent, vertical);
    }
  }
  return frames;
}

/** Extend the camera bounds with one pane at the positions shared by the comparison. */
export function includeFlowAt(bounds: Bounds, geometry: { tree: FlowTree; ink: ReadonlyMap<string, Bounds> }, positions: Positions) {
  const frames = flowFrames(geometry.tree, id => {
    const p = positions[id], local = geometry.ink.get(id);
    if (!p || !local) return;
    const ink = glyph(p.x, p.y, 0);
    include(ink, local, p.x, p.y);
    include(bounds, ink);
    return { ink, entryY: p.y, opacity: 1 };
  });
  for (const { bounds: frame } of frames.values()) include(bounds, frame);
}

/** Pack actual glyphs and complete child frames bottom up. Every first child
 * uses x=0 in its parent's coordinates. Only the sibling packing axis flips. */
export function layoutFlow(tree: FlowTree, radius: (id: string) => number, ink: (id: string) => Bounds = id => glyph(0, 0, radius(id))) {
  const positions: Positions = Object.create(null);
  const footprints = new Map<string, Bounds>();
  const areas = new Map<string, number>();
  const frames = new Map<string, Bounds>();
  const entries = new Map<string, { kids: string[]; y: number }>();
  // Reserve the shared first row before the parent measures the columns.
  // Translating direct child offsets shifts their whole subtrees at placement.
  function alignEntries(columns: string[]) {
    let baseline = 0;
    for (const id of columns) baseline = Math.max(baseline, entries.get(id)?.y ?? 0);
    for (const id of columns) {
      const entry = entries.get(id);
      if (!entry || entry.y === baseline) continue;
      const shift = baseline - entry.y;
      for (const kid of entry.kids) positions[kid].y += shift;
      footprints.get(id)!.y2 += shift;
      frames.get(id)!.y2 += shift;
    }
  }
  for (let i = tree.families.length - 1; i >= 0; i--) {
    const { id, kids, vertical } = tree.families[i];
    const r = radius(id), own = { ...ink(id) };
    const ownArea = footprintAreaOf(2 * r);
    const area = kids.reduce((sum, kid) => sum + areas.get(kid)!, ownArea);
    areas.set(id, area);
    if (kids.length) {
      if (!vertical) alignEntries(kids);
      let rowTop = 0;
      for (const kid of kids) rowTop = Math.min(rowTop, footprints.get(kid)!.y1);
      // Use the same additive padded area as the sector seed. The equivalent
      // linear scale per station leaves more clearance beside a large branch.
      const gap = flowGap * Math.max(1, Math.sqrt(area / ((kids.length + 1) * ownArea)));
      const header = own.y2 + gap - rowTop;
      entries.set(id, { kids, y: header });
      const contents = { ...own, y1: 0 };
      let last = 0;
      kids.forEach((kid, k) => {
        const box = footprints.get(kid)!;
        const x = vertical || !k ? 0 : last + gap - box.x1;
        const y = vertical && k ? last + gap - box.y1 : header;
        positions[kid] = { x, y };
        last = vertical ? y + box.y2 : x + box.x2;
        include(contents, box, x, y);
      });
      const frame = enclose(contents, 0);
      frames.set(id, frame);
      include(own, frame);
    }
    footprints.set(id, own);
  }
  const bounds: Bounds = { x1: 0, y1: 0, x2: 0, y2: 0 };
  alignEntries(tree.roots);
  tree.roots.forEach((id, i) => {
    const box = footprints.get(id)!;
    const x = i ? bounds.x2 + flowGap - box.x1 : 0;
    positions[id] = { x, y: 0 };
    include(bounds, box, x);
  });
  // Frames are local minimums until their parent's turn. Keep each owner's
  // rail anchored. If its allocation grew along its run, divide only the
  // surplus among the gaps so the last step can reach the other end.
  const allocated = new Map<string, Bounds>();
  let rootBottom = -Infinity;
  for (const id of tree.roots) rootBottom = Math.max(rootBottom, frames.get(id)?.y2 ?? -Infinity);
  for (const { id, kids, vertical } of tree.families) {
    const own = frames.get(id);
    if (!own) continue;
    const p = positions[id];
    const box = allocated.get(id) ?? {
      x1: own.x1 + p.x, y1: own.y1 + p.y, x2: own.x2 + p.x, y2: rootBottom,
    };
    allocated.set(id, box);
    include(footprints.get(id)!, box, -p.x, -p.y);
    const extra = Math.max(0, vertical ? box.y2 - p.y - own.y2 : box.x2 - p.x - own.x2);
    const step = kids.length > 1 ? extra / (kids.length - 1) : 0;
    kids.forEach((kid, i) => {
      const q = positions[kid];
      q.x += p.x + (vertical ? 0 : i * step);
      q.y += p.y + (vertical ? i * step : 0);
      const child = frames.get(kid);
      if (!child) return;
      const f = { x1: child.x1 + q.x, x2: child.x2 + q.x, y1: child.y1 + q.y, y2: child.y2 + q.y };
      fillCrossAxis(f, box, vertical);
      allocated.set(kid, f);
    });
  }
  return { positions, footprints, frames: allocated, bounds };
}

/** Keep the original containment elements for native neighborhood traversal.
 * Reading-order edges have their own identities and use the skeleton's skin. */
export function flowElements(built: BuiltElements, tree: FlowTree | null,
  transition?: { previous: FlowTree; added: string; removed: string }, version?: BuiltElements | null): BuiltElements {
  if (!tree) return built;
  const elements: CyElement[] = [];
  const occupied = new Set(built.elements.map(el => String(el.data.id)));
  // A diff union carries exits for the animation. Size and colour belong to the version on screen.
  const versionNodes = version && new Map(version.elements.filter(e => !e.data.source).map(e => [e.data.id, e]));
  const shares = new Map<string, number>();
  // Keep labels off their reading rail. A container in a row has the
  // space above its entry; its subflow opens below.
  const horizontal = new Set(tree.orderedRoots ? tree.roots : []);
  const groups = new Set<string>();
  for (const f of tree.families) {
    if (f.kids.length) groups.add(f.id);
    if (!f.vertical) for (const id of f.kids) horizontal.add(id);
  }
  for (const el of built.elements) {
    if ([el.data.id, el.data.source, el.data.target].includes(VIRTUAL_ROOT)) continue;
    if (!el.data.source) {
      const id = String(el.data.id);
      const current = versionNodes?.get(id);
      const data = current?.data ?? el.data;
      const classes = current && !groups.has(id) ? el.classes?.split(' ').filter(c => c !== 'container').join(' ') : el.classes;
      shares.set(id, Number(data.share ?? 0));
      const side = horizontal.has(id) ? (groups.has(id) ? 'above' : 'below') : 'right';
      elements.push({ ...el, classes, data: { ...data, flowLabelSide: side } });
      continue;
    }
    elements.push(el.classes?.split(' ').includes('contains') ? { ...el, classes: el.classes + ' gb-flow-parent' } : el);
  }
  const orderEdges = (topology: FlowTree) => {
    const edges = new Map<string, CyElement>();
    // A run contributes one vote, irrespective of the number of steps it has.
    // Pool only runs with a shared immediate owner (a real or virtual grandparent).
    const byOwner = new Map(topology.families.filter(f => f.ordered).map(f => [f.id, f.kids]));
    const runShare = (kids: string[]) => kids.reduce((sum, id) => sum + (shares.get(id) ?? 0), 0) / kids.length;
    function pool(owners: string[]) {
      const runs: string[][] = [];
      for (const owner of owners) {
        const kids = byOwner.get(owner);
        if (kids) runs.push(kids);
      }
      if (!runs.length) return;
      const share = runs.reduce((sum, kids) => sum + runShare(kids), 0) / runs.length;
      for (const kids of runs) connect(kids, share);
    }
    function connect(kids: string[], share: number) {
      for (let i = 1; i < kids.length; i++) {
        const source = kids[i - 1], target = kids[i];
        let id = 'flow:' + JSON.stringify([source, target]);
        while (occupied.has(id)) id += '_';
        edges.set(id, skeletonEdge(id, source, target, share, false, 'gb-flow-order'));
      }
    }
    if (topology.orderedRoots) connect(topology.roots, runShare(topology.roots));
    pool(topology.roots);
    for (const { kids } of topology.families) if (kids.length) pool(kids);
    return edges;
  };
  const current = orderEdges(tree);
  if (transition) {
    const previous = orderEdges(transition.previous);
    for (const [id, edge] of current) if (!previous.has(id)) edge.classes += ' ' + transition.added;
    for (const [id, edge] of previous) {
      if (current.has(id) || !shares.has(String(edge.data.source)) || !shares.has(String(edge.data.target))) continue;
      edge.classes += ' ' + transition.removed;
      elements.push(edge);
    }
  }
  for (const edge of current.values()) elements.push(edge);
  return { ...built, elements };
}
