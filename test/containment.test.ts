import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildElements, buildModel, defineProfile, graphStyle, LIGHT_THEME, edgeKindHidden } from '../dist/internal.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-containment-'));
await build({ entryPoints: ['src/layout/divide.ts'], bundle: true, platform: 'node', format: 'esm', outfile: path.join(dir, 'divide.mjs') });
const { partitionElements } = await import(pathToFileURL(path.join(dir, 'divide.mjs')).href);

test('legacy contains relations cannot recolor, hide or reparent the real skeleton', () => {
  const profile = defineProfile({ id: 'collision', edgePalette: { contains: '#ff0000' }, edgeWidth: { contains: 5 } });
  const model = buildModel([
    { id: 'a', label: 'A' }, { id: 'a1', label: 'A1', parent: 'a' },
    { id: 'b', label: 'B' }, { id: 'b1', label: 'B1', parent: 'b' },
  ], [{ source: 'a1', target: 'b1', kind: 'contains' }, { source: 'b1', target: 'a1', kind: 'contains' }, { source: 'a', target: 'a1', kind: 'contains' }]);
  const { elements } = buildElements(model, profile);
  const skeleton = elements.filter(e => e.classes?.split(' ').includes('contains'));
  const relations = elements.filter(e => e.classes?.split(' ').includes('gb-relation-contains'));
  assert.ok(skeleton.length >= 2);
  assert.equal(relations.length, 3);
  assert.equal(new Set(elements.map(e => e.data.id)).size, elements.length, 'legacy duplicate containment must not share a Cytoscape id with the skeleton');
  const hidden = new Set(['contains']);
  for (const edge of [...skeleton, ...relations]) {
    assert.equal(edgeKindHidden(edge.classes!.split(' ').includes('contains'), edge.data.kind as string, hidden), relations.includes(edge));
  }
  const sheet = graphStyle(LIGHT_THEME, profile);
  assert.equal(sheet.filter(r => r.selector === 'edge.contains').length, 1, 'palette and width must not override skeleton styling');
  assert.ok(sheet.some(r => r.selector === 'edge.gb-relation-contains'));
  const partition = partitionElements(elements);
  assert.equal(partition.compOf.get('a1'), 'a');
  assert.equal(partition.compOf.get('b1'), 'b', 'semantic contains must not overwrite the physical parent, or cause a cycle');
  assert.ok(partition.components.every((c: any) => c.edges.every((e: any) => e.classes.split(' ').includes('contains'))));
});
