/* Drag moves the camera. A stationary hold temporarily probes the graph. */
import type { Viewport } from './camera';

export interface Point { x: number; y: number }
export interface TouchTarget<T> { id: string; inspectable: boolean; value: T }
export const HOLD_MS = 450;
export interface TouchCue {
  move(point: Point): void;
  gather(onFinish: () => void): void;
  release(finishGather: boolean): void;
}
export interface TouchActions<T> {
  cue?(point: Point): TouchCue;
  probePoint?(contact: Point): Point;
  hit(p: Point): TouchTarget<T> | null;
  preview(target: T | null): void;
  select(target: T | null): void;
  viewport(): Viewport;
  move(view: Viewport): void;
  limits(): { min: number; max: number };
  interact(): void;
}
const TAP_MS = 350, DOUBLE_MS = 350, SLOP = 8;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Recognize a pair on the same physical target, close in both time and screen space. */
export function tapPair() {
  let last: { id: string; point: Point; time: number } | null = null;
  return {
    clear() { last = null; },
    matches(id: string, point: Point) {
      const time = Date.now();
      const paired = last?.id === id && time - last.time < DOUBLE_MS && distance(last.point, point) <= SLOP * 3;
      last = paired ? null : { id, point, time };
      return paired;
    },
  };
}

export function touchGestures<T>(actions: TouchActions<T>) {
  const fingers = new Map<number, Point>();
  const probePoint = actions.probePoint ?? ((p: Point) => p);
  let mode: 'pending' | 'pan' | 'gather' | 'probe' = 'pending';
  let start: Point | null = null;
  let startedAt = 0;
  let target: TouchTarget<T> | null = null;
  let beforeGesture: TouchTarget<T> | null = null;
  let shown: TouchTarget<T> | null = null;
  let cue: TouchCue | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const preview = (hit: TouchTarget<T> | null) => {
    if (shown?.id !== hit?.id) actions.preview(hit?.value ?? null);
    shown = hit;
  };
  // Sweeping across a gap keeps the last hit until another hit or a blank tap.
  const probe = (aim: Point) => {
    const hit = actions.hit(aim);
    if (hit) preview(hit);
  };
  const endHold = (finishGather = false) => {
    clearTimeout(timer);
    cue?.release(finishGather);
    cue = undefined;
  };
  const taps = tapPair();
  let pinch: { ids: number[]; center: Point; distance: number; view: Viewport } | null = null;
  const anchor = () => {
    const entries = [...fingers];
    pinch = entries.length < 2 ? null : {
      ids: entries.slice(0, 2).map(([id]) => id),
      center: middle(entries[0][1], entries[1][1]),
      distance: distance(entries[0][1], entries[1][1]), view: actions.viewport(),
    };
  };
  const reset = () => {
    fingers.clear(); pinch = null; start = null; target = null;
    mode = 'pending';
  };
  return {
    down(id: number, point: Point) {
      actions.interact();
      fingers.set(id, point);
      if (fingers.size > 1) {
        if (mode === 'probe') preview(beforeGesture);
        endHold(); mode = 'pan'; taps.clear();
        anchor(); return;
      }
      start = point; startedAt = Date.now();
      beforeGesture = shown;
      target = actions.hit(point);
      cue = actions.cue?.(probePoint(point));
      timer = setTimeout(() => {
        mode = 'gather'; taps.clear();
        const activeCue = cue;
        const enterProbe = () => {
          if (cue !== activeCue || mode !== 'gather') return;
          mode = 'probe';
          probe(probePoint(fingers.get(id)!));
        };
        if (activeCue) activeCue.gather(enterProbe);
        else enterProbe();
      }, HOLD_MS);
    },
    move(id: number, point: Point) {
      const previous = fingers.get(id);
      if (!previous) return;
      actions.interact(); fingers.set(id, point);
      if (fingers.size > 1) {
        if (!pinch) return;
        const a = fingers.get(pinch.ids[0]), b = fingers.get(pinch.ids[1]);
        if (!a || !b) return;
        const center = middle(a, b), limits = actions.limits();
        const zoom = Math.max(limits.min, Math.min(limits.max,
          pinch.view.zoom * distance(a, b) / Math.max(1, pinch.distance)));
        const ratio = zoom / pinch.view.zoom;
        actions.move({ zoom, pan: {
          x: center.x - (pinch.center.x - pinch.view.pan.x) * ratio,
          y: center.y - (pinch.center.y - pinch.view.pan.y) * ratio,
        } });
        return;
      }
      let from = previous;
      if (mode === 'pending' && start && distance(start, point) > SLOP) {
        endHold(); mode = 'pan'; taps.clear(); from = start;
      }
      if (mode === 'pan') {
        const view = actions.viewport();
        actions.move({ zoom: view.zoom, pan: {
          x: view.pan.x + point.x - from.x,
          y: view.pan.y + point.y - from.y,
        } });
      } else {
        const aim = probePoint(point);
        cue?.move(aim);
        if (mode === 'probe') probe(aim);
      }
    },
    up(id: number, point: Point) {
      if (!fingers.delete(id)) return;
      if (cue || mode === 'probe') {
        const aim = probePoint(point);
        cue?.move(aim);
        if (mode === 'probe') probe(aim);
      }
      endHold(mode === 'gather');
      if (mode === 'pending' && start && Date.now() - startedAt < TAP_MS && distance(start, point) <= SLOP) {
        const hit = actions.hit(point);
        if (hit?.id === target?.id) {
          preview(hit);
          if (!hit) actions.select(null);
        }
        if (hit?.inspectable && hit.id === target?.id) {
          if (taps.matches(hit.id, point)) actions.select(hit.value);
        } else taps.clear();
      } else taps.clear();
      if (fingers.size === 0) reset();
      else anchor();
    },
    cancel() {
      endHold(); reset(); taps.clear();
      shown = null; actions.preview(null);
    },
    dispose() { endHold(); reset(); taps.clear(); },
  };
}
