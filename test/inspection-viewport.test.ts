import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectionViewport, readViewport } from '../src/react/camera.ts';

test('a saved camera keeps its zoom and pan while the live viewport moves', () => {
  let zoom = 1;
  const pan = { x: 10, y: 20 };
  const cy = { zoom: () => zoom, pan: () => pan };
  const first = readViewport(cy);
  zoom = 2;
  pan.x = 80;
  const second = readViewport(cy);
  pan.y = 50;
  assert.deepEqual(first, { zoom: 1, pan: { x: 10, y: 20 } });
  assert.deepEqual(second, { zoom: 2, pan: { x: 80, y: 20 } });
});

const current = { zoom: 1, pan: { x: 0, y: 0 } };
const frame = (box: { x1: number; x2: number; y1: number; y2: number }, target: 'node' | 'edge' | 'preview' = 'node') =>
  inspectionViewport(current, box, 400, 60, 350, 0.02, 4, target);

test('an asymmetric structural neighborhood fits the central 80% of the exposed pane', () => {
  const box = { x1: 10, x2: 1500, y1: -130, y2: 400 };
  const view = frame(box)!;
  assert.equal(box.x1 * view.zoom + view.pan.x, 40);
  assert.equal(box.x2 * view.zoom + view.pan.x, 360);
  assert.equal((box.y1 + box.y2) / 2 * view.zoom + view.pan.y, 205);
});

test('a small node has a close-up ceiling and a search preview uses reading scale', () => {
  const dot = { x1: 5, x2: 20, y1: 5, y2: 20 };
  assert.equal(frame(dot)!.zoom, 1.5);
  assert.equal(frame(dot, 'preview')!.zoom, 1);
});

test('visible endpoints keep their camera; an endpoint behind the sheet brings both into view', () => {
  const box = { x1: 55, x2: 240, y1: 155, y2: 265 };
  assert.equal(frame(box, 'edge'), null);
  box.y2 = 600;
  const view = frame(box, 'edge')!;
  assert.ok(view.zoom < current.zoom);
  assert.ok(box.y1 * view.zoom + view.pan.y >= 60);
  assert.ok(box.y2 * view.zoom + view.pan.y <= 350);
});
