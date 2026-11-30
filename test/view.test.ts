/* Views: unstacked shows one layer, stacked shows any chosen layers; search only marks hits, ranked by how close they match; standing a layer up or laying it flat is linear interpolation along t. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildElements, buildModel, defineProfile, originView, planeView, projectPlanes, queryMarker, resolveView, searchNodes } from '../dist/internal.js';

const LAYERS = [
  { id: 'req', label: 'Requirements', structural: true },
  { id: 'rule', label: 'Rules', structural: false },
];

test('planeView: stacked with all selected by default; unstacked shows everything on one plane (an explicit one-layer pick is kept); stacked picks any layers, all selected = null', () => {
  const home = planeView({}, LAYERS);
  assert.equal(home.planes, true);
  assert.ok(home.layers == null);
  assert.equal(planeView({ planes: false }, LAYERS).layers, null, 'floors off shows every layer together');
  assert.deepEqual(planeView({ planes: false, layers: ['rule'] }, LAYERS).layers, ['rule']);
  assert.ok(planeView({ planes: true }, LAYERS).layers == null);
  assert.deepEqual(planeView({ planes: true, layers: ['rule'] }, LAYERS).layers, ['rule']);
  // All selected, out of order, with an unknown layer: normalized to declaration order; all selected is null.
  assert.equal(planeView({ planes: true, layers: ['rule', 'req'] }, LAYERS).layers, null);
  assert.deepEqual(planeView({ planes: true, layers: ['nope', 'rule'] }, LAYERS).layers, ['rule']);
  // Unstacked is one picture: a multi-select has no meaning there, so it falls back to everything.
  assert.equal(planeView({ planes: false, layers: ['rule', 'req'] }, LAYERS).layers, null);
  assert.equal(planeView({ planes: false, layers: ['nope'] }, LAYERS).layers, null);
  // Already normalized input comes back as is (same reference, so downstream does no extra work).
  const v = { planes: true, layers: ['rule'] };
  assert.equal(planeView(v, LAYERS), v);
});

test('Flow and stacked layouts share the selected layers, including a hidden middle layer', () => {
  const layers = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const flow = planeView({ flow: true, planes: true, layers: ['c', 'gone', 'a'] }, layers);
  assert.equal(flow.planes, false);
  assert.deepEqual(flow.layers, ['a', 'c']);
  assert.deepEqual(planeView({ ...flow, flow: false, planes: true }, layers).layers, flow.layers);
  assert.equal(planeView({ ...flow, layers: ['gone'] }, layers).layers, null);
});

test('planeView: a single-layer graph has no layers to choose, planes is ignored', () => {
  const v = planeView({ planes: true, layers: ['req'] }, [LAYERS[0]]);
  assert.equal(v.planes, false);
  assert.equal(v.layers, null);
});

test('searchNodes: exact → prefix → contains → id → content, shorter first within a tier', () => {
  const m = buildModel([
    { id: 'n1', label: 'Delete board' },
    { id: 'n2', label: 'Board' },
    { id: 'n3', label: 'Board view' },
    { id: 'kanban', label: 'other' },
    { id: 'n5', label: 'x', data: { note: 'about the board' } },
  ], []);
  assert.deepEqual(searchNodes(m, 'board'), ['n2', 'n3', 'n1', 'n5']);
  assert.deepEqual(searchNodes(m, 'KANBAN'), ['kanban']);
  assert.deepEqual(searchNodes(m, '  '), []);
});

test('searchNodes: several words — if some match all, only those; otherwise fall back to the most matched', () => {
  const m = buildModel([
    { id: 'a', label: 'User login' },
    { id: 'b', label: 'Login for user' },
    { id: 'c', label: 'User profile' },
    { id: 'd', label: 'Audit', data: { note: 'user login audit' } },
    { id: 'e', label: 'New order' },
    { id: 'f', label: 'Add stock' },
  ], []);
  // Whole-phrase hits rank before word hits; matching all words only in content ranks after matching all in the name.
  assert.deepEqual(searchNodes(m, 'user login'), ['a', 'd', 'b']);
  // Nobody matches both: it naturally becomes "or".
  assert.deepEqual(searchNodes(m, 'new add'), ['e', 'f']);
  assert.deepEqual(searchNodes(m, 'user  profile'), ['c']);
});

test('searchNodes: /…/ is a regex; a broken one is treated as text', () => {
  const m = buildModel([
    { id: 'n1', label: 'DOC-BASIC-05' },
    { id: 'n2', label: 'DOC-BASIC-5x' },
    { id: 'n3', label: 'see /(x/' },
  ], []);
  assert.deepEqual(searchNodes(m, '/basic-\\d+$/'), ['n1']);
  assert.deepEqual(searchNodes(m, '/(x/'), ['n3']);
  const mk = queryMarker('user login');
  assert.deepEqual('Login for user'.match(mk), ['Login', 'user']);
});

test('resolveView: search does not change visibility, it only reports hits', () => {
  const m = buildModel([{ id: 'a', label: 'Login' }, { id: 'b', label: 'Register', parent: 'a' }], []);
  const els = buildElements(m, defineProfile({ id: 'v' })).elements;
  const all = resolveView(m, els, {});
  const q = resolveView(m, els, { query: 'register' });
  assert.deepEqual([...q.visible].sort(), [...all.visible].sort());
  assert.deepEqual([...q.hits], ['b']);
});

test('projectPlanes: t=0 is unchanged, t=1 is full 2.5D, in between is a linear interpolation of the two', () => {
  const pos = { a: { x: 10, y: 20 }, r: { x: 30, y: 40 } };
  const layerOf = new Map([['a', 'req'], ['r', 'rule']]);
  const flat = projectPlanes(pos, layerOf, LAYERS, {}, 0).positions;
  const full = projectPlanes(pos, layerOf, LAYERS, {}, 1).positions;
  const half = projectPlanes(pos, layerOf, LAYERS, {}, 0.5).positions;
  assert.deepEqual(flat, pos);
  for (const id of ['a', 'r']) {
    assert.ok(Math.abs(half[id].x - (flat[id].x + full[id].x) / 2) < 1e-9);
    assert.ok(Math.abs(half[id].y - (flat[id].y + full[id].y) / 2) < 1e-9);
  }
  assert.ok(full.r.y < full.a.y, 'the upper layer is on top');
});

test('projectPlanes: layers laid out side by side are each centered on the shared plate when raised', () => {
  const pos = { a1: { x: 0, y: 0 }, a2: { x: 200, y: 100 }, r1: { x: 1000, y: 0 }, r2: { x: 1200, y: 100 } };
  const layerOf = new Map([['a1', 'req'], ['a2', 'req'], ['r1', 'rule'], ['r2', 'rule']]);
  const { positions: p, plates } = projectPlanes(pos, layerOf, LAYERS, { shear: 0 }, 1);
  assert.ok(Math.abs(p.a1.x - p.r1.x) < 1e-9 && Math.abs(p.a2.x - p.r2.x) < 1e-9, 'one above the other, not apart');
  const span = (q) => Math.max(...q.points.map((c) => c[0])) - Math.min(...q.points.map((c) => c[0]));
  assert.ok(span(plates[0]) < 600, 'the plate fits one layer, not both side by side');
});

test('originView: a view pointing at sources this data does not have is treated as not given — switching data never filters to a blank screen', () => {
  const v = { origins: ['a.json'] };
  assert.equal(originView(v, ['a.json', 'b.json']), v, 'all present: unchanged (same reference)');
  assert.deepEqual(originView({ origins: ['a.json', 'x.json'] }, ['a.json']).origins, ['a.json']);
  assert.equal(originView({ origins: ['x.json'] }, ['a.json']).origins, null, 'none present: no filtering');
  const m = buildModel([{ id: 'a', label: 'a', origin: 'a.json' }, { id: 'b', label: 'b', origin: 'b.json' }], []);
  const els = buildElements(m, defineProfile({ id: 'o' })).elements;
  const stale = resolveView(m, els, originView({ origins: ['gone.json'] }, ['a.json', 'b.json']));
  assert.deepEqual([...stale.visible].sort(), ['a', 'b']);
});

test('frame in projectPlanes: plates only surround the visible nodes, only for layers that have them, and no coordinate moves', () => {
  const pos = { a: { x: 0, y: 0 }, b: { x: 1000, y: 800 }, r: { x: 500, y: 400 } };
  const layerOf = new Map([['a', 'req'], ['b', 'req'], ['r', 'rule']]);
  const whole = projectPlanes(pos, layerOf, LAYERS, {}, 1);
  const part = projectPlanes(pos, layerOf, LAYERS, {}, 1, new Set(['a']));
  assert.deepEqual(part.positions, whole.positions);
  assert.deepEqual(part.plates.map((p) => p.layer), ['req'], 'the rules layer is filtered empty, so no empty plate is drawn');
  const span = (p) => Math.max(...p.points.map((q) => q[0])) - Math.min(...p.points.map((q) => q[0]));
  assert.ok(span(part.plates[0]) < span(whole.plates[0]), 'the plate shrinks to the visible part');
});

test('projectPlanes: empty depth does not set floor spacing or collapse neighboring glyphs', () => {
  const layerOf = new Map([['a', 'req'], ['b', 'req'], ['c', 'req'], ['r', 'rule']]);
  const sizes = { a: { w: 90, h: 60 }, b: { w: 50, h: 50 }, c: { w: 40, h: 50 }, r: { w: 40, h: 40 } };
  const project = (depth: number) => projectPlanes({
    a: { x: 0, y: 0 }, b: { x: 20, y: 30 }, c: { x: 0, y: depth }, r: { x: 50, y: 0 },
  }, layerOf, LAYERS, {}, 1, null, sizes);
  const normal = project(1_000), far = project(100_000);
  for (const raised of [normal, far]) {
    const p = raised.positions;
    for (const [a, b] of [['a', 'b'], ['b', 'c'], ['a', 'c']]) {
      assert.ok(Math.abs(p[a].x - p[b].x) + 1e-8 >= (sizes[a].w + sizes[b].w) / 2 ||
        Math.abs(p[a].y - p[b].y) + 1e-8 >= (sizes[a].h + sizes[b].h) / 2, 'upright footprints are separate');
    }
    const [bottom, top] = raised.plates;
    assert.ok(top.points[2][1] < bottom.points[0][1], 'adjacent plates have clearance');
  }
  const spacing = ({ plates }) => plates[0].points[0][1] - plates[1].points[0][1];
  assert.ok(Math.abs(spacing(normal) - spacing(far)) < 0.01);
});

test('projectPlanes: two one-node floors reserve room for their measured nodes', () => {
  const p = { a: { x: 0, y: 0 }, r: { x: 0, y: 15000 } };
  const membership = new Map([['a', 'req'], ['r', 'rule']]);
  const spacing = (size: number) => {
    const dims = { a: { w: size, h: size }, r: { w: size, h: size } };
    const { positions } = projectPlanes(p, membership, LAYERS, {}, 1, null, dims);
    return positions.a.y - positions.r.y;
  };
  assert.ok(spacing(40) >= 40 && spacing(40) < 160);
  assert.equal(spacing(80), 2 * spacing(40));
});

test('projectPlanes: a wider floor does not stretch the same pair on a sparse floor', () => {
  const pos = { a: { x: 0, y: 0 }, b: { x: 80, y: 60 },
    c: { x: 0, y: 0 }, d: { x: 80, y: 60 }, e: { x: 600, y: 180 } };
  const layers = new Map([['a', 'req'], ['b', 'req'], ['c', 'rule'], ['d', 'rule'], ['e', 'rule']]);
  const { positions: p } = projectPlanes(pos, layers, LAYERS);
  for (const axis of ['x', 'y']) {
    assert.ok(Math.abs((p.b[axis] - p.a[axis]) - (p.d[axis] - p.c[axis])) < 1e-8);
  }
});
