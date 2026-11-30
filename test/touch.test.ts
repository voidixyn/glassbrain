import { test } from 'node:test';
import assert from 'node:assert/strict';
import { touchGestures } from '../dist/internal.js';

type Point = { x: number; y: number };
function setup(t: any, probePoint?: (contact: Point) => Point) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const previews: (string | null)[] = [], selections: (string | null)[] = [];
  let view = { zoom: 1, pan: { x: 0, y: 0 } };
  const feedback: string[] = [];
  const gatherings: (() => void)[] = [];
  const finishGather = () => {
    const finish = gatherings.shift();
    assert.ok(finish, 'expected a gathering animation');
    finish();
  };
  const gesture = touchGestures({
    probePoint,
    cue: () => ({
      move() {},
      gather: onFinish => { feedback.push('gather'); gatherings.push(onFinish); },
      release: finish => feedback.push(finish ? 'finish then fade' : 'fade'),
    }),
    hit: (p) => {
      if (p.x < 0) return null;
      const id = p.y < -20 ? 'layer' : p.y < 0 ? 'edge' : p.x < 100 ? 'a' : 'b';
      return { id, inspectable: id !== 'layer', value: id };
    },
    preview: (v) => previews.push(v), select: (v) => selections.push(v),
    viewport: () => structuredClone(view), move: (v) => { view = v; },
    limits: () => ({ min: 0.5, max: 4 }), interact() {},
  });
  t.after(() => gesture.dispose());
  const tap = (x = 20, y = 20) => { gesture.down(1, { x, y }); gesture.up(1, { x, y }); };
  return { gesture, previews, selections, feedback, finishGather, tap, view: () => view };
}

test('tap previews on lift, persists; double tap selects without moving the camera', (t) => {
  const { gesture, previews, selections, view } = setup(t);
  gesture.down(1, { x: 20, y: 20 });
  assert.deepEqual(previews, []); assert.deepEqual(selections, []);
  gesture.up(1, { x: 20, y: 20 });
  assert.deepEqual(previews, ['a']);
  t.mock.timers.tick(100);
  gesture.down(1, { x: 21, y: 20 }); gesture.up(1, { x: 21, y: 20 });
  assert.deepEqual(selections, ['a']); assert.equal(previews.at(-1), 'a');
  assert.deepEqual(view(), { zoom: 1, pan: { x: 0, y: 0 } });
});

test('early drag pans from touchdown and can never become a probe or tap', (t) => {
  const { gesture, previews, selections, feedback, view } = setup(t);
  gesture.down(1, { x: 20, y: 20 });
  t.mock.timers.tick(449);
  gesture.move(1, { x: 24, y: 20 });
  assert.equal(view().pan.x, 0);
  gesture.move(1, { x: 120, y: 20 });
  assert.equal(view().pan.x, 100);
  t.mock.timers.tick(600);
  gesture.move(1, { x: 100, y: 30 }); gesture.up(1, { x: 100, y: 30 });
  assert.deepEqual(view(), { zoom: 1, pan: { x: 80, y: 10 } });
  assert.deepEqual(feedback, ['fade']);
  assert.deepEqual(previews, []); assert.deepEqual(selections, []);
});

test('hold on blank space probes at the live position only after gathering', (t) => {
  const { gesture, previews, selections, finishGather, tap, view } = setup(t);
  tap(120);
  gesture.down(1, { x: -20, y: 20 });
  t.mock.timers.tick(450);
  gesture.move(1, { x: 20, y: 20 });
  t.mock.timers.tick(1000); assert.deepEqual(previews, ['b']);
  finishGather(); assert.deepEqual(previews, ['b', 'a']);
  gesture.move(1, { x: -10, y: 20 }); gesture.move(1, { x: 20, y: -10 });
  gesture.move(1, { x: -10, y: -10 });
  gesture.up(1, { x: -10, y: -10 });
  assert.deepEqual(previews, ['b', 'a', 'edge']);
  assert.deepEqual(selections, []); assert.equal(view().pan.x, 0);
  tap(-10); assert.deepEqual(previews, ['b', 'a', 'edge', null]);
});

test('probe release keeps its offset hit through a pan and a subsequent pinch', (t) => {
  const { gesture, previews, selections, finishGather } = setup(t, p => ({ x: p.x, y: p.y - 28 }));
  const hold = (x: number) => {
    gesture.down(1, { x, y: 35 });
    t.mock.timers.tick(450); finishGather();
  };
  hold(20);
  gesture.up(1, { x: 20, y: 20 });
  assert.deepEqual(previews, ['a', 'edge']);
  gesture.down(1, { x: 120, y: 35 });
  gesture.move(1, { x: 170, y: 35 }); gesture.up(1, { x: 170, y: 35 });
  hold(120);
  gesture.down(2, { x: 170, y: 35 });
  gesture.up(2, { x: 170, y: 35 }); gesture.up(1, { x: 120, y: 35 });
  assert.deepEqual(previews, ['a', 'edge', 'b', 'edge']);
  assert.deepEqual(selections, []);
});

test('lift during gathering finishes the cue without probing or claiming the next touch', (t) => {
  const { gesture, feedback, previews, selections, finishGather } = setup(t);
  gesture.down(1, { x: 20, y: 20 });
  t.mock.timers.tick(450);
  gesture.up(1, { x: 20, y: 20 });
  gesture.down(1, { x: 120, y: 20 });
  t.mock.timers.tick(450); finishGather(); // The released animation finishes during the new hold.
  assert.deepEqual(previews, []);
  finishGather(); gesture.up(1, { x: 120, y: 20 });
  assert.deepEqual(feedback, ['gather', 'finish then fade', 'gather', 'fade']);
  assert.deepEqual(previews, ['b']); assert.deepEqual(selections, []);
});

test('a pinch takes over an active probe and restores the prior tap preview', (t) => {
  const { gesture, previews, finishGather, tap } = setup(t);
  tap(120);
  gesture.down(1, { x: 20, y: 20 });
  t.mock.timers.tick(450); finishGather();
  gesture.down(2, { x: -20, y: 20 });
  gesture.move(2, { x: -120, y: 20 });
  gesture.up(1, { x: 20, y: 20 });
  gesture.up(2, { x: -120, y: 20 });
  assert.deepEqual(previews, ['b', 'a', 'b']);
});

test('a second finger during gathering cancels the pending probe', (t) => {
  const { gesture, previews, finishGather } = setup(t);
  gesture.down(1, { x: 20, y: 20 }); t.mock.timers.tick(450);
  gesture.down(2, { x: 120, y: 20 });
  finishGather();
  assert.deepEqual(previews, []);
});

test('a hold no longer selects; selection is still the double tap', (t) => {
  const { gesture, selections, tap } = setup(t);
  gesture.down(1, { x: 20, y: 20 }); gesture.move(1, { x: 23, y: 21 });
  t.mock.timers.tick(600); assert.deepEqual(selections, []);
  gesture.up(1, { x: 23, y: 21 }); assert.deepEqual(selections, []);
  tap(); assert.deepEqual(selections, [], 'a hold cannot be the first tap');
  tap(); assert.deepEqual(selections, ['a']);
});

test('two fingers pan and zoom about their moving midpoint, including at the zoom limit', (t) => {
  const { gesture, view, selections, previews } = setup(t);
  gesture.down(1, { x: 20, y: 20 }); gesture.down(2, { x: 120, y: 20 });
  gesture.move(1, { x: 10, y: 30 }); gesture.move(2, { x: 210, y: 30 });
  assert.deepEqual(view(), { zoom: 2, pan: { x: -30, y: -10 } });
  gesture.move(2, { x: 1010, y: 30 });
  assert.deepEqual(view(), { zoom: 4, pan: { x: 230, y: -50 } });
  const count = previews.length;
  gesture.up(2, { x: 1010, y: 30 }); gesture.move(1, { x: 130, y: 30 });
  t.mock.timers.tick(600); gesture.up(1, { x: 130, y: 30 });
  assert.equal(previews.length, count); assert.deepEqual(selections, []);
});

test('navigation cancels a tap, and reanchors when fingers change', (t) => {
  const { gesture, selections, tap, view } = setup(t);
  tap(); gesture.down(1, { x: 20, y: 20 }); t.mock.timers.tick(200);
  gesture.down(2, { x: 120, y: 20 }); t.mock.timers.tick(600);
  gesture.move(2, { x: 220, y: 20 });
  gesture.down(3, { x: 320, y: 20 }); gesture.up(1, { x: 20, y: 20 });
  const before = structuredClone(view());
  gesture.move(3, { x: 320, y: 20 }); assert.deepEqual(view(), before);
  gesture.up(2, { x: 220, y: 20 }); gesture.up(3, { x: 320, y: 20 }); tap();
  assert.deepEqual(selections, []);
});

test('cancel clears preview; next gesture starts clean', (t) => {
  const { gesture, previews, selections, tap } = setup(t);
  gesture.down(1, { x: 20, y: 20 }); gesture.cancel(); t.mock.timers.tick(600);
  assert.equal(previews.at(-1), null); assert.deepEqual(selections, []);
  tap(); assert.deepEqual(selections, []);
  gesture.down(1, { x: 20, y: 20 }); gesture.dispose(); t.mock.timers.tick(600);
  assert.deepEqual(selections, []);
});

test('double tap opens the same edge; layers only preview; blank tap clears selection', (t) => {
  const { tap, selections } = setup(t);
  tap(); tap(120); tap(120, -30); tap(120, -30);
  tap(20); t.mock.timers.tick(351); tap(20); tap(70);
  assert.deepEqual(selections, []);
  tap(70, -10); assert.deepEqual(selections, []);
  tap(70, -10); assert.deepEqual(selections, ['edge']);
  tap(-10); assert.deepEqual(selections, ['edge', null]);
});


test('a hold cannot be the second tap or seed the next double tap', (t) => {
  const { gesture, selections, tap } = setup(t);
  tap();
  gesture.down(1, { x: 20, y: 20 });
  t.mock.timers.tick(350);
  gesture.up(1, { x: 20, y: 20 });
  assert.deepEqual(selections, []);
  tap(); assert.deepEqual(selections, []);
  tap(); assert.deepEqual(selections, ['a']);
});
