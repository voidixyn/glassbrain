import assert from 'node:assert/strict';
import test from 'node:test';
import { graphMarkdown, graphStats, readingDocument } from '../demo/readable.mjs';

test('reading counts follow visible text across inline formatting, table cells and code', () => {
  const source = '# Book**ing**\n\n| State | Next |\n|---|---|\n| Pending | [Send invite](https://example.org/long/url) |\n\n`request_id`';
  assert.equal(readingDocument(source).words, 7);
});

test('the graph count uses the words in its readable Markdown projection', () => {
  const model = {
    nodes: [{ id: 'db/abc', label: 'Booking', kind: 'state', data: {
      id: 'db/abc', label: 'Booking', name: 'Booking', description: '**Reply** pending',
      source: 'Meeting notes', children: ['private-id'], internal: 'unshown field',
    } }, { id: 'private-id', parent: 'db/abc', label: 'Calendar' }],
    edges: [{ source: 'db/abc', target: 'private-id', kind: 'uses', data: { source: 'db/abc', target: 'private-id' } }],
  };
  const profile = { kindLabels: { state: 'Agent state', uses: 'uses' }, detail: { skip: ['internal'] } };
  const source = graphMarkdown(model, profile);
  assert.match(source, /Booking contains Calendar\./);
  assert.match(source, /Booking links to Calendar \(uses\)\./);
  assert.doesNotMatch(source, /db\/abc|private-id|unshown/);
  const { words } = readingDocument(source);
  assert.equal(words, 17);
  assert.deepEqual(graphStats(model, profile), { words, nodes: 2, parentLinks: 1, edges: 1 });
});

test('only ordered siblings receive sequence sentences, in declared order', () => {
  const parent = { id: 'p', label: 'Checklist', data: { unordered: false } };
  const nodes = [parent, { id: 'save', label: 'Save', parent: 'p', order: 2 }, { id: 'edit', label: 'Edit', parent: 'p', order: 1 }];
  const model = { nodes, edges: [{ source: 'save', target: 'edit', kind: 'requires' }] };
  const ordered = graphMarkdown(model);
  assert.match(ordered, /Edit precedes Save\./);
  assert.match(ordered, /Save links to Edit \(requires\)\./);
  parent.data.unordered = true;
  assert.doesNotMatch(graphMarkdown(model), /precedes/);
  assert.equal(readingDocument(ordered).words - graphStats(model).words, 3);
});
