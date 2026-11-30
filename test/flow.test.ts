import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildElements, buildModel, defaultProfile, diffPositions, flowFrames, includeFlowAt, flowElements, flowTree, layoutFlow, type GraphNode } from '../dist/internal.js';

const node = (id: string, parent?: string, order?: number): GraphNode => ({ id, label: id, parent, order });
const chain = [node('root'), node('a', 'root', 1), node('b', 'root', 2), node('c', 'root', 3),
  node('e', 'b', 2), node('d', 'b', 1), node('f', 'c', 1), node('g', 'c', 2),
  node('h', 'g', 1), node('i', 'g', 2), node('j', 'g', 3)];
const build = (nodes: GraphNode[]) => buildElements(buildModel(nodes, []), defaultProfile);
const radius = (id: string) => id === 'g' ? 65 : id === 'j' ? 9 : 22;
const ink = (id: string) => ({ x1: -radius(id), y1: -radius(id), x2: radius(id) + (id === 'd' ? 480 : 40), y2: radius(id) });
const project = (nodes: GraphNode[]) => {
  const built = build(nodes), tree = flowTree(built.elements);
  return { built, tree, projected: flowElements(built, tree), ...layoutFlow(tree, radius, ink) };
};
const sequence = (built: ReturnType<typeof build>) => built.elements.filter(el => el.classes?.split(' ').includes('gb-flow-order'));

test('each owner and its first child share a rail; every sibling frame clears the preceding frame', () => {
  const { positions, tree, footprints } = project(chain);
  for (const { id, vertical, kids } of tree.families) {
    const p = positions[id], frame = footprints.get(id)!;
    if (kids.length) assert.equal(positions[kids[0]].x, p.x);
    kids.forEach((child, i) => {
      const q = positions[child], box = footprints.get(child)!;
      assert.ok(p.y + ink(id).y2 < q.y + box.y1);
      assert.ok(p.x + frame.x1 <= q.x + box.x1 && p.x + frame.x2 >= q.x + box.x2);
      assert.ok(p.y + frame.y1 <= q.y + box.y1 && p.y + frame.y2 >= q.y + box.y2);
      if (!i) return;
      const prev = kids[i - 1], last = positions[prev], bounds = footprints.get(prev)!;
      if (vertical) {
        assert.equal(q.x, last.x);
        assert.ok(last.y + bounds.y2 < q.y + box.y1);
      } else {
        assert.equal(q.y, last.y);
        assert.ok(last.x + bounds.x2 < q.x + box.x1);
      }
    });
  }
  assert.deepEqual(tree.families.filter(f => f.kids.length).map(f => [f.id, f.vertical]), [
    ['root', true], ['b', false], ['c', false], ['g', true],
  ]);
});

test('the live frames match the recursive allocation, preserve their entry rails and enclose their children', () => {
  const nodes = [...chain, node('x'), node('y', 'x', 1), node('k', 'f', 1)];
  const { positions, tree, frames: solved } = project(nodes);
  const frames = new Map([...flowFrames(tree, id => {
    const p = positions[id], b = ink(id);
    return { entryY: p.y, opacity: 1, ink: { x1: p.x + b.x1, x2: p.x + b.x2, y1: p.y + b.y1, y2: p.y + b.y2 } };
  })].map(([id, f]) => [id, f.bounds]));
  assert.equal(frames.get('root')!.y2, frames.get('x')!.y2);
  const siblings = ['b', 'c'].map(id => frames.get(id)!);
  assert.equal(siblings[0].x1, siblings[1].x1);
  assert.equal(siblings[0].x2, siblings[1].x2);
  const row = ['f', 'g'].map(id => frames.get(id)!);
  assert.equal(row[0].y1, row[1].y1);
  assert.equal(row[0].y2, row[1].y2);
  assert.ok(row[0].x2 < row[1].x1);
  assert.ok(!frames.has('k'));
  for (const [id, b] of frames) {
    const { x, y } = positions[id];
    for (const side of ['x1', 'y1', 'x2', 'y2'] as const) assert.ok(Math.abs(b[side] - solved.get(id)![side]) < 1e-8);
    assert.equal(b.y1, y);
    const parent = nodes.find(n => n.id === id)!.parent;
    if (parent) {
      const owner = frames.get(parent)!;
      assert.ok(owner.x1 < b.x1 && owner.x2 > b.x2 && owner.y1 < b.y1 && owner.y2 > b.y2);
    }
    assert.ok(b.x1 < x && x < b.x2);
  }
});

test('a historical branch in the diff union cannot enlarge the current version’s nodes', () => {
  const history = build(chain);
  const current = build(chain.filter(n => n.parent !== 'g'));
  const view = flowElements(history, flowTree(current.elements), undefined, current);
  const node = (built: typeof view, id: string) => built.elements.find(e => e.data.id === id)!;
  assert.ok(Number(node(history, 'g').data.leaves) > 0);
  for (const { data } of current.elements.filter(e => !e.data.source)) {
    const projected = node(view, String(data.id));
    assert.equal(projected.data.leaves, data.leaves);
    assert.equal(projected.data.share, data.share);
  }
  assert.ok(!node(view, 'g').classes?.split(' ').includes('container'));
  assert.ok(node(view, 'j'));
});

test('comparison framing includes both versions at their shared coordinates after a branch is removed', () => {
  const before = buildModel(chain, []);
  const after = buildModel(chain.filter(n => n.parent !== 'g'), []);
  const old = project(before.nodes), now = project(after.nodes);
  const shared = diffPositions({ before, after }, old.positions, now.positions);
  assert.notDeepEqual(old.positions.g, now.positions.g);
  assert.deepEqual(shared.g, now.positions.g);
  const bounds = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
  for (const { tree } of [old, now]) {
    const labels = new Map(tree.families.map(({ id }) => [id, ink(id)]));
    includeFlowAt(bounds, { tree, ink: labels }, shared);
    for (const { id } of tree.families) {
      const p = shared[id], b = ink(id);
      assert.ok(bounds.x1 <= p.x + b.x1 && bounds.x2 >= p.x + b.x2);
      assert.ok(bounds.y1 <= p.y + b.y1 && bounds.y2 >= p.y + b.y2);
    }
  }
  // Even the last historical leaf and its enclosing frame fit below the common owner.
  assert.ok(bounds.y2 > shared.j.y + ink('j').y2);
});

test('parallel columns reserve the largest first-entry clearance, including multiple roots', () => {
  const nodes = [...chain, node('x'), node('y', 'x', 1), node('k', 'f', 1), node('m', 'f', 2)];
  const { positions: p } = project(nodes);
  assert.equal(p.a.y, p.y.y);
  assert.equal(p.k.y, p.h.y);
  assert.ok(p.i.y > p.h.y && p.m.y > p.k.y);
});

test('unequal-length cousin runs get one vote each, while an unordered cousin keeps its semantic link', () => {
  const nodes = [...chain, node('extra', 'b', 3), { ...node('un', 'root', 4), data: { unordered: true } },
    node('last', 'un', 1), node('first', 'un', 2)];
  const built = buildElements(buildModel(nodes, [{ id: 'explicit', source: 'last', target: 'first', kind: 'ref' }]), defaultProfile);
  const tree = flowTree(built.elements);
  const projected = flowElements(built, tree), steps = sequence(projected);
  const share = (id: string) => Number(built.elements.find(e => e.data.id === id)!.data.share);
  const expected = ((share('d') + share('e') + share('extra')) / 3 + (share('f') + share('g')) / 2) / 2;
  for (const source of ['d', 'e', 'f']) assert.equal(steps.find(e => e.data.source === source)!.data.share, expected);
  assert.deepEqual(tree.families.find(f => f.id === 'un')?.kids, ['last', 'first']);
  assert.ok(!steps.some(e => e.data.source === 'last' || e.data.source === 'first'));
  assert.ok(projected.elements.some(e => e.data.id === 'explicit'));
});

test('a frame follows the last fading child and disappears when all its children have left', () => {
  const { tree, positions } = project(chain);
  const at = (alpha: number) => flowFrames(tree, id => {
    const { x, y } = positions[id];
    return { entryY: y, opacity: id === 'd' ? alpha : id === 'e' ? 0 : 1,
      ink: { x1: x - 20, x2: x + 20, y1: y - 20, y2: y + 20 } };
  });
  assert.equal(at(.35).get('b')?.opacity, .35);
  assert.ok(!at(0).has('b'));
  assert.equal(at(0).get('root')?.opacity, 1);
});

test('the structural projection retains containment, native shares and semantic edges alongside consecutive steps', () => {
  const collision = 'flow:' + JSON.stringify(['d', 'e']);
  const model = buildModel(chain, [{ id: collision, source: 'j', target: 'b', kind: 'return' }]);
  const built = buildElements(model, defaultProfile);
  const projected = flowElements(built, flowTree(built.elements));
  const steps = sequence(projected);
  assert.deepEqual(steps.map(el => [el.data.source, el.data.target]), [
    ['a', 'b'], ['b', 'c'], ['d', 'e'], ['f', 'g'], ['h', 'i'], ['i', 'j'],
  ]);
  const ids = projected.elements.map(el => el.data.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(projected.elements.some(el => el.data.id === collision && el.data.kind === 'return'));
  assert.equal(projected.elements.filter(el => el.classes?.includes('gb-flow-parent')).length, chain.length - 1);
  const shares = new Map(built.elements.map(e => [e.data.id, Number(e.data.share)]));
  const mean = (ids: string[]) => ids.reduce((sum, id) => sum + shares.get(id)!, 0) / ids.length;
  const root = mean(['a', 'b', 'c']);
  const cousins = (mean(['d', 'e']) + mean(['f', 'g'])) / 2;
  const deep = mean(['h', 'i', 'j']);
  for (const [kids, expected] of [
    [['a', 'b', 'c'], root], [['d', 'e'], cousins], [['f', 'g'], cousins], [['h', 'i', 'j'], deep],
  ] as const) {
    for (const target of kids.slice(1)) {
      const step = steps.find(e => e.data.target === target)!;
      assert.equal(step.data.share, expected);
      assert.equal(step.data.flowStart, undefined);
      assert.equal(step.data.flowEndpoint, undefined);
    }
  }
  assert.equal(model.edges.length, 1);
  assert.equal(flowElements(built, null), built);
});

test('inserted and displaced steps receive the same arrival and departure marks as the version transition', () => {
  const old = flowTree(build(chain.filter(n => n.id !== 'b' && n.parent !== 'b')).elements);
  const { built, tree } = project(chain);
  const edges = sequence(flowElements(built, tree, { previous: old, added: 'arrive', removed: 'leave' }));
  const tags = (a: string, b: string) => edges.find(e => e.data.source === a && e.data.target === b)?.classes?.split(' ');
  assert.ok(tags('a', 'c')?.includes('leave'));
  assert.ok(tags('a', 'b')?.includes('arrive'));
  assert.ok(tags('b', 'c')?.includes('arrive'));
  assert.deepEqual(tags('i', 'j'), ['contains', 'gb-flow-order']);
});

test('a very wide group and a deep branch use the same geometry, with every node and reading edge present', () => {
  const wide = Array.from({ length: 4000 }, (_, i) => node('sub-' + i, 'h', i + 1));
  const deep = Array.from({ length: 60 }, (_, i) => node('deep-' + i, i ? 'deep-' + (i - 1) : 'i', 1));
  const { positions, projected } = project([...chain, ...wide, ...deep]);
  assert.equal(Object.keys(positions).length, chain.length + 4060);
  assert.equal(new Set(Object.values(positions).map(p => p.x + ',' + p.y)).size, Object.keys(positions).length);
  assert.equal(sequence(projected).length, 6 + 3999);
  assert.equal(positions['sub-0'].y, positions['sub-3999'].y);
  assert.ok(positions['sub-3999'].x > positions['sub-3998'].x);
  assert.equal(positions['deep-59'].x, positions.i.x);
});

test('only runs with a definite order produce reading edges, including numbered roots', () => {
  for (const nodes of [
    [{ ...node('r'), data: { unordered: true } }, node('c', 'r', 1), node('d', 'r', 2)],
    [node('r'), node('c', 'r'), node('d', 'r')],
    [node('r'), node('c', 'r', 1), node('d', 'r', 1)],
    [],
  ]) assert.equal(sequence(project(nodes).projected).length, 0);
  const forest = project([node('late', undefined, 2), node('early', undefined, 1)]);
  assert.ok(forest.positions.early.x < forest.positions.late.x);
  assert.deepEqual(sequence(forest.projected).map(e => [e.data.source, e.data.target]), [['early', 'late']]);
});
