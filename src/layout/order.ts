/* glassbrain · inherited sector seeds, followed by ordinary force relaxation.
 * Split the outer circle into n + 1 sectors, leaving sector 0 empty at the top.
 * Descendants subdivide their parent's angular interval around the same origin.
 * Numbered children keep their rank; unnumbered children shuffle. Normal angular
 * offsets stay inside each assigned sector. No post-solve constraints or rotation.
 */
import type { CyElement } from '../elements';
import type { Positions } from './planes';
import { LAYOUTS } from './presets';

export interface OrderInfo {
  /** child id → parent id (the element table's parent, virtual root included). */
  parentOf: Map<string, string>;
  /** Node ids in a numbered run, sorted; absent for unordered runs. */
  orderedKids: Map<string, string[]>;
  /** Every node id, for subtree walks. */
  nodeIds: Set<string>;
  /** At least one run is numbered; unnumbered runs still receive sectors. */
  any: boolean;
}

const VIRTUAL_PARENT = '';

/** Read the forest for sector seeding, including graphs with no numbered siblings. */
export function readOrder(elements: CyElement[]): OrderInfo | null {
  const nodeIds = new Set<string>();
  const rawParent = new Map<string, string>();
  const rawOrder = new Map<string, number | null>();
  for (const el of elements) {
    const id = el.data.id as string | undefined;
    if (!id || el.data.source) continue;
    nodeIds.add(id);
    const p = (el.data.parentId ?? el.data.parent) as string | undefined;
    if (p) rawParent.set(id, p);
    const raw = el.data.order;
    rawOrder.set(id, typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null);
  }
  const parentOf = new Map<string, string>();
  const kids = new Map<string, { id: string; order: number | null }[]>();
  for (const [id, p] of rawParent) {
    // The page drops the layer anchor (the root) from the model it draws, so a numbered run can lose its parent.
    // Those children still form a run: give them a virtual parent instead of silently dropping the order.
    const parent = nodeIds.has(p) ? p : VIRTUAL_PARENT;
    parentOf.set(id, parent);
    const order = rawOrder.get(id) ?? null;
    const arr = kids.get(parent);
    arr ? arr.push({ id, order }) : kids.set(parent, [{ id, order }]);
  }
  const orderedKids = new Map<string, string[]>();
  let any = false;
  for (const [parent, list] of kids) {
    if (list.length < 2 || list.some((k) => k.order === null)) continue;
    const sorted = [...list].sort((a, b) => a.order! - b.order!).map((k) => k.id);
    const seen = new Set<number>();
    let unique = true;
    for (const k of list) {
      if (seen.has(k.order!)) { unique = false; break; }
      seen.add(k.order!);
    }
    // Duplicates are an error the validator reports; here they would make the order arbitrary, so the run is left alone.
    if (!unique) continue;
    orderedKids.set(parent, sorted);
    any = true;
  }
  const roots = [...nodeIds].filter(id => !rawParent.has(id));
  if (roots.length > 1 && roots.every(id => rawOrder.get(id) !== null) && new Set(roots.map(id => rawOrder.get(id))).size === roots.length) {
    orderedKids.set(VIRTUAL_PARENT, roots.sort((a,b) => rawOrder.get(a)! - rawOrder.get(b)!)); any = true;
  }
  return nodeIds.size ? { parentOf, orderedKids, nodeIds, any } : null;
}

/** Unnumbered siblings shuffle their sectors; numbered siblings keep their rank. */
function shuffled(ids: string[], random: () => number): string[] {
  const out = [...ids].sort();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Layouts use the same native clearance and padded area, then interpret the
// budget as a radius (sector view) or as a rectangular reservation (flow).
export const layoutGap = LAYOUTS['cose-bilkent'].opts.idealEdgeLength as number;
export const footprintAreaOf = (diameter: number) => (diameter + layoutGap) ** 2;
export const centerClearance = (a: number, b: number) => layoutGap + (a + b) / 2;

export function childLists(info: OrderInfo) {
  const children = new Map<string, string[]>();
  for (const [id, parent] of info.parentOf) {
    const list = children.get(parent);
    if (list) list.push(id);
    else children.set(parent, [id]);
  }
  return children;
}

const TAU = Math.PI * 2;
type Dimensions = Record<string, { w: number; h: number }>;

/** Sector assignment constrains only the seed; the force solver owns the final positions. */
export function orderSeed(elements: CyElement[], info: OrderInfo, dims: Dimensions = {}, random = Math.random): Positions {
  const children = childLists(info);
  const diameter = (id: string) => {
    const d = dims[id];
    return d ? Math.hypot(d.w, d.h) : layoutGap;
  };
  // A padded node occupies a disk. Areas add in a subtree, so its
  // equivalent disk diameter is the square root of the sum of squared diameters.
  const areas = new Map<string, number>();
  const footprintArea = (id: string): number => {
    const cached = areas.get(id);
    if (cached !== undefined) return cached;
    const area = footprintAreaOf(diameter(id)) +
      (children.get(id) ?? []).reduce((sum, child) => sum + footprintArea(child), 0);
    areas.set(id, area);
    return area;
  };
  // Box–Muller, σ = one eighth of a sector. A one-line 3σ cap keeps a margin to both boundaries.
  const offset = (span: number) => {
    const z = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(TAU * random());
    return Math.max(-3, Math.min(3, z)) * span / 8;
  };
  const out: Positions = {};
  const placeChildren = (
    parent: string | null, ids: string[], parentRadius: number,
    sector?: { from: number; to: number },
  ) => {
    const list = info.orderedKids.get(parent ?? VIRTUAL_PARENT) ?? shuffled(ids, random);
    if (!list.length) return;
    // Only the outer circle leaves a gap; descendants partition the inherited interval.
    // Sibling count sets the local packing scale. Inherited angles set bearings
    // only: dividing distance by them multiplies every ancestor's fan-out.
    const slots = list.length + (sector ? 0 : 1);
    const packingAngle = TAU / slots;
    const span = sector ? (sector.to - sector.from) / list.length : packingAngle;
    list.forEach((id, i) => {
      const middle = sector ? sector.from + (i + 0.5) * span : -Math.PI / 2 + (i + 1) * span;
      const angle = middle + offset(span);
      const clearance = centerClearance(diameter(parent ?? VIRTUAL_PARENT), diameter(id));
      const radius = Math.max(parentRadius + clearance, Math.sqrt(footprintArea(id)) / packingAngle);
      const p = { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
      out[id] = p;
      placeChildren(id, children.get(id) ?? [], radius, { from: middle - span / 2, to: middle + span / 2 });
    });
  };
  const roots = [...info.nodeIds].filter(id => !info.parentOf.has(id));
  if (children.has(VIRTUAL_PARENT)) roots.push(VIRTUAL_PARENT);
  if (roots.length === 1) {
    const root = roots[0];
    out[root] = { x: 0, y: 0 };
    placeChildren(root, children.get(root) ?? [], 0);
  } else {
    placeChildren(null, roots, 0);
  }
  delete out[VIRTUAL_PARENT];
  return out;
}
