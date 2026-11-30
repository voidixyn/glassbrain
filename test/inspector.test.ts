import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildModel, diffModels, unionSides } from '../dist/core.js';
import DetailPanel, { inspect, ObjectDetails } from '../dist/react/DetailPanel.js';

const before = buildModel([
  { id: 'a', label: 'First' }, { id: 'b', label: 'Second' },
  { id: 'old', label: 'Old name', parent: 'a', data: { description: 'Before text', count: 0, secret: 'hidden' } },
], [{ source: 'old', target: 'a', kind: 'link', label: 'Old edge' }]);
const after = buildModel([
  { id: 'a', label: 'First' }, { id: 'b', label: 'Second' },
  { id: 'new', label: 'New name', parent: 'b', data: { description: 'After text', count: null, secret: 'hidden' } },
], [{ source: 'new', target: 'a', kind: 'link', label: 'New edge' }]);
const delta = diffModels(before, after, { key: n => ['old', 'new'].includes(n.id) ? 'person' : n.id });
const sides = unionSides(delta);
const props = { spec: { skip: ['secret'] }, kindLabels: {}, colorOf: () => '#777', onClose() {}, onPick() {} };

test('matched node details keep the original fields, parent links, identity and directed edge on each side', () => {
  const target = { node: 'new' };
  const html = renderToStaticMarkup(createElement(ObjectDetails, { ...props, delta,
    before: inspect(sides.before, target, before.index.get('old')), after: inspect(after, target) }));
  for (const text of ['Old name', 'New name', 'First', 'Second', 'Moved', 'old', 'new', 'Before text', 'After text', '0', 'null']) {
    assert.ok(html.includes('>' + text + '<'), text);
  }
  assert.ok(!html.includes('hidden</'));
  const relation = html.match(/<section class="gb-rel-section" aria-label="Out-edges">(.*?)<\/section>/s)?.[1] ?? '';
  for (const [tag, label] of [['del', 'Old edge'], ['ins', 'New edge']]) {
    const change = relation.match(new RegExp(`<${tag}[^>]*>(.*?)</${tag}>`))?.[1] ?? '';
    assert.ok(change.includes('>link<span class="gb-rel-note"> (' + label + ')</span>'));
  }
  assert.doesNotMatch(html, /gb-delta-mark/);
});

test('an added object shows a single copy and a matched edge compares its own fields', () => {
  const target = { edge: { source: 'new', target: 'a', kind: 'link' } };
  const right = inspect(after, target);
  const added = renderToStaticMarkup(createElement(ObjectDetails, { ...props, delta, after: right }));
  assert.match(added, />Added</);
  assert.doesNotMatch(added, /gb-value-diff/);
  const edge = renderToStaticMarkup(createElement(ObjectDetails, { ...props, delta, after: right, before: inspect(sides.before, target) }));
  for (const text of ['Changed', 'Old edge', 'New edge', 'From', 'To']) assert.ok(edge.includes('>' + text + '<'), text);
});

test('standalone detail panel still accepts host snapshots and markdown renderers', () => {
  const html = renderToStaticMarkup(createElement(DetailPanel, { ...props,
    node: { id: 'p', label: 'Name', kind: '', detail: { description: 'Text', flags: ['legacy-tag'] } },
    renderText: text => 'host:' + text }));
  assert.match(html, /host:Text/);
  assert.match(html, />flags</);
  assert.match(html, /legacy-tag/);
});

test('node navigation folds two rows per section and keeps incoming and outgoing peers separate', () => {
  const nodes = ['hub', ...Array.from({ length: 6 }, (_, i) => 'child-' + i)].map(id => ({
    id, label: id, ...(id === 'hub' ? {} : { parent: 'hub' }),
  }));
  const model = buildModel(nodes, nodes.slice(1).map(({ id }, i) => ({
    source: i < 3 ? 'hub' : id, target: i < 3 ? id : 'hub', label: 'link-' + i,
  })));
  const html = renderToStaticMarkup(createElement(ObjectDetails, { ...props, after: inspect(model, { node: 'hub' }) }));
  const sections = [...html.matchAll(/<section class="gb-rel-section" aria-label="([^"]+)">(.*?)<\/section>/gs)];
  assert.deepEqual(sections.map(([, title, body]) => [title, (body.match(/<li>/g) || []).length]),
    [['Contains', 4], ['In-edges', 2], ['Out-edges', 2]]);
  assert.match(sections[0][2], />2 more</);
  assert.match(sections[1][2], /link-3.*child-3.*link-4.*child-4.*1 more/);
  assert.match(sections[2][2], /link-0.*child-0.*link-1.*child-1.*1 more/);
});

test('sibling navigation uses document order, shows only meaningful ranks and stops at both ends', () => {
  const panel = (unordered: boolean, id: string) => {
    const model = buildModel([
      { id: 'root', label: 'Root', data: { unordered } },
      { id: 'a', label: 'First', parent: 'root', order: 1 },
      { id: 'b', label: 'Last', parent: 'root', order: 2 },
    ], []);
    return renderToStaticMarkup(createElement(ObjectDetails, { ...props, after: inspect(model, { node: id }) }));
  };
  for (const unordered of [true, false]) {
    const first = panel(unordered, 'a'), last = panel(unordered, 'b');
    for (const [html, back, next, order] of [[first, true, false, 1], [last, false, true, 2]] as const) {
      const arrows = html.match(/<button[^>]*aria-label="(?:Previous|Next) sibling[^"]*"[^>]*>/g) ?? [];
      assert.deepEqual(arrows.map(b => b.includes('disabled')), [back, next]);
      assert.equal(html.includes('<span>' + order + '</span>'), !unordered);
    }
    assert.doesNotMatch(panel(unordered, 'root'), /class="gb-position"/);
  }
});
