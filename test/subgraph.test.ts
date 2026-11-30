import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import GraphCanvas from '../dist/react/GraphCanvas.js';
import { buildModel, diffModels, originsOf, projectSubgraph, subgraphFloors } from '../dist/core.js';

const model = buildModel([
  { id: 'root', label: 'Root' },
  { id: 'a', label: 'Branch', parent: 'root', order: 2, origin: 'tree' },
  { id: 'b', label: 'First', parent: 'a', order: 1, origins: ['tree', 'notes'] },
  { id: 'c', label: 'Second', parent: 'a', order: 2, origin: 'tree' },
  { id: 'x', label: 'Outside', parent: 'root', order: 1 },
], [{ source: 'b', target: 'c', origin: 'links' }, { source: 'c', target: 'x', origin: 'other-links' }]);
const ids = m => m.nodes.map(n => n.id);

test('canvas matches renamed nodes in whole graphs and subtrees with labelled comparisons', () => {
  const before = buildModel([{ id: 'old', label: 'Branch' }], []);
  const after = buildModel([{ id: 'new', label: 'Branch' }], []);
  const labels = { before: 'first', after: 'second' };
  for (const subtree of [undefined, 'new']) {
    let comparison;
    renderToStaticMarkup(createElement(GraphCanvas, {
      model: after, view: { subtree }, matchKey: n => n.label,
      compareWith: { model: before, options: { labels } },
      note: (_, delta) => { comparison = delta; return null; },
    }));
    assert.equal(comparison.resolved.get('old'), 'new');
    assert.equal(comparison.counts.kept, 1);
    assert.deepEqual(comparison.labels, labels);
  }
});

test('a subtree is rooted locally, includes leaves and internal edges, and keeps the editable graph intact', () => {
  assert.equal(projectSubgraph(model, {}), model);
  const local = projectSubgraph(model, { subtree: 'a', origins: ['notes'] });
  assert.deepEqual(ids(local), ['a', 'b', 'c']);
  assert.equal(local.index.get('a').parent, undefined);
  assert.equal(model.index.get('a').parent, 'root');
  assert.deepEqual(local.edges, model.edges.slice(0, 1));
  assert.deepEqual(ids(projectSubgraph(model, { subtree: 'c' })), ['c']);
  assert.deepEqual(ids(projectSubgraph(model, { subtree: 'gone' })), []);
  const floors = subgraphFloors(local, []);
  assert.equal(floors.anchor, 'a');
  assert.deepEqual(floors.layers.map(l => l.id), ['b','c']);
  assert.equal(floors.model.index.get('c').layer, 'c');
  assert.equal(model.index.get('c').layer, undefined);
});

test('file projection respects shared ownership, edge contributions and ancestor context', () => {
  assert.deepEqual(ids(projectSubgraph(model, { origins: ['notes'] })), ['root', 'a', 'b']);
  assert.ok(originsOf(model).includes('links'));
  const links = projectSubgraph(model, { origins: ['links'] });
  assert.deepEqual(ids(links), ['root', 'a', 'b', 'c']);
  assert.deepEqual(links.edges, model.edges.slice(0, 1));
  assert.deepEqual(ids(projectSubgraph(model, { origins: ['missing'] })), []);
});

test('versions resolve membership independently, including either empty side of a comparison', () => {
  const next = buildModel(model.nodes.map(n => n.id === 'b' ? { ...n, parent: 'x' } : n), model.edges);
  const a = projectSubgraph(model, { subtree: 'a' });
  const b = projectSubgraph(next, { subtree: 'a' });
  const delta = diffModels(a, b);
  assert.equal(delta.byId.get('b').kind, 'removed');
  assert.ok(next.index.has('b'));
  assert.equal(delta.after.edges.length, 0);
  const absent = projectSubgraph(model, { subtree: 'absent' });
  assert.equal(diffModels(a, absent).counts.removed, 3);
  assert.equal(diffModels(absent, b).counts.added, 2);
});

test('floor availability depends on branches, including forests larger than sixteen', () => {
  const graph = nodes => buildModel(nodes.map(n => ({ label: n.id, ...n })), []);
  for (const nodes of [[], [{ id: 'r' }], [{ id: 'r' }, { id: 'only', parent: 'r' }]]) {
    assert.equal(subgraphFloors(graph(nodes), []).layers.length, 0);
  }
  const forest = graph(Array.from({ length: 17 }, (_, i) => ({ id: 'root-' + i })));
  assert.deepEqual(subgraphFloors(forest, []).layers.map(l => l.id), ids(forest));
});
