import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kindDistribution, kindSummary } from '../dist/core.js';

const sample = (sizes: number[]) => sizes.flatMap((n, i) => Array.from({ length: n }, () => ({ kind: `k${i}` })));

test('fragmentation uses the whole distribution, including a sparse tail', () => {
  const mountain = kindDistribution(sample([25,8,8,7,6,6,5,4,2,2,2,2,2,1,1,1,1]));
  assert.equal(mountain.total, 83);
  assert.equal(mountain.reason, 'too fragmented');
  assert.ok(Math.abs(mountain.fragmentation - 3.061) < .001);
  assert.equal(kindDistribution(sample([10000])).reason, null);
  assert.equal(kindDistribution(sample([9999,1])).reason, null, 'one rare kind is allowed');
  assert.equal(kindDistribution(sample([9000,...Array(1000).fill(1)])).reason, 'too fragmented', 'dominant category must not conceal a fragmented tail');
  assert.equal(kindDistribution(sample(Array(2000).fill(5))).reason, 'too fragmented');
  assert.equal(kindDistribution(sample([...Array(49).fill(1),...Array(49).fill(2)])).reason, 'too fragmented');
  assert.equal(kindDistribution(sample(Array(6).fill(100))).reason, null);
});

test('empty, small and untyped populations have finite metrics and explicit denominators', () => {
  for (const items of [[], [{}], [{kind:'only'}], sample(Array(9).fill(1))]) {
    const d = kindDistribution(items);
    assert.ok(Number.isFinite(d.fragmentation));
    assert.equal(d.reason, null);
  }
  const d = kindDistribution([...sample([8,2]), ...Array(90).fill({})]);
  assert.equal(d.typed, 10);
  assert.equal(d.total, 100);
  assert.equal(d.missing, 90);
  assert.equal(d.fragmentation, kindDistribution(sample([8,2])).fragmentation, 'missing kind cannot dilute the test');
  assert.match(kindSummary('node', d, { k0: '\u7ae0\u8282' }), /\u7ae0\u8282 8\/100/);
  assert.equal(kindSummary('edge', d), 'edge kinds: 2 | k0 8/100 | k1 2/100 | (no kind) 90/100');
});

test('kind names may coincide with ordinary JavaScript property names', async () => {
  const {defineProfile} = await import('../dist/core.js');
  const p = defineProfile({id:'kinds',kindLabels:{constructor:'Named'}});
  const d = kindDistribution([{kind:'constructor'},{kind:'__proto__'}]);
  assert.equal(p.nodePalette.constructor, undefined);
  assert.match(kindSummary('node',d,p.kindLabels), /Named 1\/2/);
  assert.match(kindSummary('node',d), /__proto__ 1\/2/);
});
