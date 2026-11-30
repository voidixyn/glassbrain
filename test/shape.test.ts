import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-shape-'));
await build({ entryPoints: ['src/diagnostics/shape.ts', 'cli/restructure.ts', 'src/layout/order.ts'], bundle: true, platform: 'node', format: 'esm', outdir: dir, outbase: '.' });
const { analyzeShape } = await import(pathToFileURL(path.join(dir, 'src/diagnostics/shape.js')).href);
const { restructure } = await import(pathToFileURL(path.join(dir, 'cli/restructure.js')).href);
const { readOrder, orderSeed } = await import(pathToFileURL(path.join(dir, 'src/layout/order.js')).href);
const n = (id: string, parent: string | null, kind = 'number', extra = {}) => ({ id, label: id, parent, kind, data: {}, ...extra });
function branches(patterns: string[][]) { return [n('r', null, 'root'), ...patterns.flatMap((ks, i) => [n(`b${i}`, 'r', 'letter'), ...ks.map((k, j) => n(`b${i}-${j}`, `b${i}`, k))])]; }
const root = (a: any) => a.branches.find((b: any) => b.parent === 'r');
test('kind trees: equal, equally different, and repeated mixtures are regular', () => {
  for (const patterns of [[['n', 'n', 'n'], ['n', 'n', 'n'], ['n', 'n', 'n']], [['n', 'n', 'n'], ['x', 'x', 'x'], ['c', 'c', 'c']], [['n', 'n', 'x'], ['n', 'n', 'x'], ['n', 'n', 'x']]]) {
    const a = analyzeShape(branches(patterns));
    assert.ok(a.peak < .20, JSON.stringify(a.branches));
  }
});
test('partial similarity exposes a candidate cluster without semantic labels', () => {
  const nodes = branches([['n', 'n', 'n'], ['n', 'n', 'n'], ['x', 'x', 'x']]);
  const a = analyzeShape(nodes);
  assert.ok(root(a).score >= .20);
  assert.ok(root(a).score < .40);
  const renamed = nodes.map(x => ({ ...x, label: 'unrelated name', data: { description: 'unrelated' } }));
  assert.deepEqual(analyzeShape(renamed).branches, a.branches);
  const plan = restructure(nodes, []);
  assert.equal(plan.removed.length, 0);
  assert.ok(plan.suggestions.length);
  assert.deepEqual(plan.nodes, nodes); // default no content or containment edits
  const grouped = restructure(nodes, [], { group: ['b0', 'b1'] });
  assert.equal(grouped.created.length, 1);
  assert.equal(grouped.nodes.length, nodes.length + 1);
  assert.equal(grouped.moves.length, 2);
  assert.equal(restructure(grouped.nodes, []).moves.length, 0);
});
test('multiplicity has degree, including below the immediate children', () => {
  const nodes = [n('r', null), ...['a', 'b', 'c'].flatMap((id, i) => [n(id, 'r', 'car'), n(id + 'body', id, 'body'), ...Array.from({ length: [4, 6, 1000][i] }, (_, j) => n(`${id}-${j}`, id + 'body', 'wheel'))])];
  const a = analyzeShape(nodes);
  assert.ok(a.distance('a', 'b') > 0);
  assert.ok(a.distance('a', 'c') > a.distance('a', 'b'));
});
test('pairs and missing kinds are explicitly unassessed', () => {
  const a = analyzeShape([n('r', null), n('a', 'r'), n('b', 'r', 'other')]);
  assert.equal(a.assessed, 0);
  assert.equal(a.unassessed, 1);
});
test('restructure preserves descriptions, incident edges, order and caller data', () => {
  const nodes = branches([['n'], ['n'], ['n']]);
  nodes.push(n('deep', 'b2-0', 'group', { data: { description: 'Keep me', link: 'node:b0' } }), n('leaf', 'deep'));
  const edges = [{ source: 'deep', target: 'b0', data: { weight: .5 } }];
  const original = JSON.stringify(nodes);
  const p = restructure(nodes, edges);
  assert.equal(JSON.stringify(nodes), original);
  assert.deepEqual(p.nodes, nodes);
  assert.deepEqual(p.edges, edges);
  assert.equal(p.removed.length, 0);
  assert.ok(p.nodes.every((x: any) => x.order === undefined));
});
test('restructure rejects cycles, unknown parents, and dangling edges', () => {
  assert.throws(() => restructure([n('a', 'b'), n('b', 'a')], []), /cycle/);
  assert.throws(() => restructure([n('a', 'missing')], []), /unknown parent/);
  assert.throws(() => restructure([n('a', null)], [{ source: 'a', target: 'missing', data: {} }]), /dangling/);
});
const randomFrom = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const angleFromTop = (p: { x: number; y: number }, origin = { x: 0, y: 0 }) =>
  (Math.atan2(p.y - origin.y, p.x - origin.x) + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);

test('outer n+1 sectors leave a top gap; descendants subdivide the parent sector, including a hidden anchor', () => {
  const els = [
    ...['a', 'b', 'c'].map((id, i) => ({ data: { id, parentId: 'hidden', order: i + 1 } })),
    ...['a1', 'a2', 'a3'].map((id, i) => ({ data: { id, parentId: 'a', order: i + 1 } })),
  ];
  const info = readOrder(els);
  const seed = orderSeed(els, info, {}, () => 0); // zero normal offset
  assert.equal(Object.keys(seed).length, els.length);
  for (let i = 0; i < 3; i++) {
    const middle = (i + 1) * Math.PI / 2;
    assert.ok(Math.abs(angleFromTop(seed[['a', 'b', 'c'][i]]) - middle) < 1e-10);
    assert.ok(Math.abs(angleFromTop(seed[`a${i + 1}`]) - (Math.PI / 4 + (i + 0.5) * Math.PI / 6)) < 1e-10,
      'descendants divide the inherited interval without another empty sector');
  }
  const large = orderSeed(els, info, Object.fromEntries(els.map(e => [e.data.id, { w: 600, h: 60 }])), () => 0);
  assert.ok(Math.hypot(large.a.x, large.a.y) > Math.hypot(seed.a.x, seed.a.y), 'measured labels reserve seed space');
});

test('normal angular samples vary ordered seeds without crossing sector boundaries or filling the top gap', () => {
  const els = [{ data: { id: 'r' } }, ...['a', 'b', 'c'].map((id, i) => ({ data: { id, parentId: 'r', order: i + 1 } }))];
  const info = readOrder(els);
  const first = orderSeed(els, info, {}, randomFrom(7));
  assert.deepEqual(first, orderSeed(els, info, {}, randomFrom(7)), 'a reproducible RNG reproduces the seed');
  assert.notDeepEqual(first, orderSeed(els, info, {}, randomFrom(8)), 'ordered siblings also get fresh samples');
  let positive = 0, negative = 0;
  for (let trial = 1; trial <= 100; trial++) {
    const seed = orderSeed(els, info, {}, randomFrom(trial));
    for (let i = 0; i < 3; i++) {
      const offset = angleFromTop(seed[['a', 'b', 'c'][i]]) - (i + 1) * Math.PI / 2;
      assert.ok(Math.abs(offset) < Math.PI / 4, 'sample stays strictly inside its assigned sector');
      if (offset > 0) positive++; else if (offset < 0) negative++;
    }
  }
  assert.ok(positive > 0 && negative > 0, 'samples occur on both sides of the middle');
  for (const random of [() => 0, () => 1 - Number.EPSILON]) {
    const seed = orderSeed(els, info, {}, random);
    assert.ok(Object.values(seed).every((p: any) => Number.isFinite(p.x) && Number.isFinite(p.y)), 'extreme draws remain finite');
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(angleFromTop(seed[['a', 'b', 'c'][i]]) - (i + 1) * Math.PI / 2) < Math.PI / 4);
  }
});

test('unordered siblings shuffle the same n+1 sectors, and forests still receive complete coordinates', () => {
  const els = [{ data: { id: 'r' } }, ...['a', 'b', 'c'].map(id => ({ data: { id, parentId: 'r', order: -1 } }))];
  const info = readOrder(els);
  assert.ok(info);
  assert.equal(info.any, false);
  // Two shuffle draws, then zero normal offsets: isolate permutation from angular sampling.
  const draws = (shuffle: number) => { let n = 0; return () => n++ < 2 ? shuffle : 0; };
  const a = orderSeed(els, info, {}, draws(0));
  const b = orderSeed(els, info, {}, draws(0.999));
  assert.equal(Object.keys(a).length, 4);
  assert.notDeepEqual(a, b);
  const slots = (p: typeof a) => Object.values(p).map((q: any) => `${q.x},${q.y}`).sort();
  assert.deepEqual(slots(a), slots(b));
  const loose = els.slice(1).map(e => ({ data: { id: e.data.id } }));
  assert.equal(Object.keys(orderSeed(loose, readOrder(loose), {}, randomFrom(1))).length, 3);
  const mixed = [...els.slice(1).map(e => ({ data: { ...e.data, parentId: 'hidden', order: 1 } })), { data: { id: 'loose' } }];
  assert.equal(Object.keys(orderSeed(mixed, readOrder(mixed), {}, randomFrom(1))).length, 4, 'hidden anchors and actual roots can coexist');
});
test('repeated forks inherit bearings without multiplying their radial spacing', () => {
  // A narrow spine with side leaves, like the family branch in Red Chamber.
  // Depth multiplies angular subdivisions, while the amount of content is linear.
  const els = [{ data: { id: 'root' } }];
  let parentId = 'root';
  const levels = 12, siblings = 5;
  for (let level = 0; level < levels; level++) {
    for (let i = 0; i < siblings; i++) {
      els.push({ data: { id: level + '-' + i, parentId, order: i + 1 } });
    }
    parentId = level + '-0';
  }
  const dims = Object.fromEntries(els.map(e => [e.data.id, { w: 60, h: 80 }]));
  const seed = orderSeed(els, readOrder(els), dims, () => 0);
  const radius = (id: string) => Math.hypot(seed[id].x, seed[id].y);
  const step = 60 + 100; // solver gap + measured node diameter
  assert.ok(radius('0-0') > radius('0-1'), 'a larger subtree still gets more room');
  for (let level = 1; level < levels; level++) {
    assert.ok(radius(level + '-0') - radius((level - 1) + '-0') >= step - 1e-8);
  }
  assert.ok(radius(parentId) < 2 * step * levels, 'distance follows depth and content');
});

test('deep trees measure without overflowing', () => {
  const nodes = Array.from({ length: 6000 }, (_, i) => n(String(i), i ? String(i - 1) : null));
  assert.equal(analyzeShape(nodes).peak, 0);
});

test('unrelated unary branches do not support an unchanged mixed fork', () => {
  const base = [n('r', null, 'root'),n('p','r','generic'),n('a','p','generic'),n('b','p','generic'),n('c','p','generic'),n('c1','c','generic')];
  const before = analyzeShape(base).branches.find((b: any) => b.parent === 'p');
  const after = analyzeShape([...base, ...Array.from({length:100},(_,i)=>[n(`x${i}`,'r','generic'),n(`y${i}`,`x${i}`,'generic')]).flat()]).branches.find((b: any) => b.parent === 'p');
  assert.equal(before.support,1);
  assert.equal(after.score,before.score);
});
test('deep unknown kinds and unary branches are reported as unassessed', () => {
  const nodes = branches([['n','n','n'],['n','n','n'],['x','x','x']]);
  const missing = nodes.map(x => x.id === 'b0-0' ? {...x,kind:undefined} : x);
  assert.equal(root(analyzeShape(missing)).assessed,false);
  const chain = analyzeShape([n('r',null),n('a','r'),n('b','a')]);
  assert.equal(chain.assessed,0);assert.equal(chain.unassessed,2);
});
test('restructure suggests complete sibling clusters and retains reading order', () => {
  const nodes = [n('r',null,'root'),...Array.from({length:6},(_,i)=>n(`p${i}`,'r','person',{order:i+1})),...Array.from({length:5},(_,i)=>n(`e${i}`,'r','event',{order:i+7}))];
  const plan = restructure(nodes,[]);
  assert.ok(plan.suggestions.some((s: any) => s.members.length === 6));
  const applied = restructure(nodes,[],{group:[...plan.suggestions.find((s: any)=>s.members.length===6).members].reverse()});
  assert.equal(applied.nodes.length,nodes.length+1);assert.equal(applied.removed.length,0);
  assert.equal(applied.moves.length,6);
  assert.equal(applied.created[0].label,'p0 & p1 & p2 & p3 & p4 & p5','provisional label follows sibling order, not argument order');
});

test('branch evidence preserves the old mean and counts every weighted sibling pair', () => {
  const nodes = branches([['a','a','a'], ['a','a','a'], ['b'], [], []]);
  const a = analyzeShape(nodes), r = root(a);
  const leaves = [3,3,1,1,1];
  const pairs = leaves.flatMap((l,i) => leaves.slice(i+1).map((other,j) => ({
    d:a.distance('b'+i, 'b'+(i+1+j)), weight:1-1/(l*other)
  })));
  const mean = pairs.reduce((sum,p) => sum+p.d, 0)/pairs.length;
  const variance = pairs.reduce((sum,p) => sum+p.weight*(p.d-mean)**2, 0)/pairs.length;
  assert.ok(Math.abs(r.branchScore - Math.sqrt(variance)/r.support) < 1e-6);
  assert.ok(r.branchScore <= r.score);
  const roster = analyzeShape([n('r',null), ...Array.from({length:12},(_,i) => n('p'+i,'r',i<2?'major':'person'))]);
  assert.equal(root(roster).pressure,12);
  assert.equal(root(roster).branchScore,0);
  assert.ok(root(roster).score >= .20);
});

test('recursive pressure discounts distant forks and ignores unary wrappers', () => {
  const tree = branches(Array.from({length:5}, () => Array(4).fill('leaf')));
  const pressure = analyzeShape(tree).pressureOf('r');
  assert.equal(pressure,13);
  const unary = [...tree.map(x => x.parent==='r' ? {...x,parent:'wrap'} : x), n('wrap','r')];
  assert.equal(analyzeShape(unary).pressureOf('r'),pressure);
  const deeper = [...tree,n('new1','b0-0'),n('new2','b0-0')];
  assert.ok(analyzeShape(deeper).pressureOf('r') > pressure);
});
