import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameTranslation, planTransition } from '../dist/internal.js';

test('a translated layout keeps its rendered pixels and has no movement beat', () => {
  const before = { a: { x: 20, y: 100 }, b: { x: -30, y: 15 } };
  const after = { a: { x: 10020, y: -4900 }, b: { x: 9970, y: -4985 } };
  const delta = frameTranslation(before, after);
  assert.deepEqual(delta, { x: 10000, y: -5000 });
  const rebased = Object.fromEntries(Object.entries(before).map(([id, p]) =>
    [id, { x: p.x + delta.x, y: p.y + delta.y }]));
  assert.equal(planTransition(null, rebased, after).worth, false);
  const zoom = 0.75, pan = { x: 123, y: -30 };
  assert.equal(rebased.a.x * zoom + pan.x - delta.x * zoom, before.a.x * zoom + pan.x);
  assert.equal(rebased.a.y * zoom + pan.y - delta.y * zoom, before.a.y * zoom + pan.y);
});

test('shared anchors determine displacement independently of additions and exits', () => {
  const a = { a: { x: 5, y: 0 }, b: { x: 10, y: 2 }, old: { x: -4000, y: -5000 } };
  const b = { a: { x: 15, y: 0 }, b: { x: 30, y: 6 }, new: { x: 8000, y: 6000 } };
  assert.deepEqual(frameTranslation(a, b), { x: 15, y: 2 });
});

test('disjoint layouts align box centers and empty frames carry no translation', () => {
  const a = { a: { x: 0, y: -10 }, b: { x: 20, y: 30 }, c: { x: 1, y: -9 } };
  const b = { d: { x: 70, y: 30 } };
  assert.deepEqual(frameTranslation(a, b), { x: 60, y: 20 });
  assert.deepEqual(frameTranslation({}, a), { x: 0, y: 0 });
  assert.deepEqual(frameTranslation(b, {}), { x: 0, y: 0 });
});
