/* One input boundary for the main canvas and the diff mirror. Mouse/trackpad
 * retain Cytoscape's dragging and selection; only touch bypasses its gestures. */
import { VIRTUAL_ROOT } from '../elements';
import type { NodeSingular, EdgeSingular } from 'cytoscape';
import { readViewport } from './camera';
import { HOLD_MS, tapPair, touchGestures, type Point, type TouchCue, type TouchTarget } from './touch';

/** A graph element, or the id of a layer. */
export type PreviewTarget = NodeSingular | EdgeSingular | string;

interface InputActions {
  interact(): void;
  cancelFly(): void;
  select(target: any | null, frame?: boolean): void;
  hover?(target: PreviewTarget | null): void;
  preview(target: PreviewTarget | null): void;
}

const PROBE_RADIUS = 4;

/** Each contact owns its cue so a released dot can finish while the next gesture starts. */
function showTouchCue(pane: HTMLElement, point: Point): TouchCue {
  const el = pane.ownerDocument.createElement('div');
  el.className = 'gb-touch-cue';
  el.setAttribute('aria-hidden', 'true');
  pane.append(el);
  const move = (next: Point) => {
    point = next;
    el.style.setProperty('--x', point.x + 'px');
    el.style.setProperty('--y', point.y + 'px');
  };
  move(point);
  const delay = 100;
  const tint = el.animate([{ opacity: 0 }, { opacity: 0.05 }], {
    delay, duration: HOLD_MS - delay, fill: 'both',
  });
  let gathering: Animation | undefined;
  const fade = () => {
    const opacity = getComputedStyle(el).opacity;
    if (Number(opacity) === 0) { el.remove(); return; }
    el.animate([{ opacity }, { opacity: 0 }], { duration: gathering ? 160 : 100, easing: 'ease-out', fill: 'forwards' })
      .onfinish = () => el.remove();
  };
  return {
    move,
    gather(onFinish) {
      tint.cancel();
      const disc = pane.ownerDocument.createElement('div');
      disc.className = 'gb-touch-disc';
      el.append(disc);
      el.style.background = 'none';
      el.style.opacity = '1';
      // Scale one small gradient. Its solid inner 80% covers the farthest corner at handoff.
      const radius = Math.hypot(Math.max(point.x, pane.clientWidth - point.x),
        Math.max(point.y, pane.clientHeight - point.y));
      const baseRadius = Math.max(1, disc.offsetWidth / 2);
      const dot = `scale(${PROBE_RADIUS / baseRadius})`;
      const reduced = pane.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches;
      gathering = disc.animate([
        { transform: reduced ? dot : `scale(${radius / (0.8 * baseRadius)})`, opacity: 0.05 },
        { offset: 0.85, opacity: 0.05 },
        { transform: dot, opacity: 0.55 },
      ], { duration: 150, easing: 'ease-out', fill: 'backwards' });
      gathering.finished.then(() => {
        // Render the resting dot at its native size after the soft disc contracts.
        disc.className = 'gb-probe-dot';
        onFinish();
      }, () => el.remove());
    },
    release(finishGather) {
      if (finishGather && gathering) gathering.finished.then(fade, () => el.remove());
      else fade();
    },
  };
}

export function installGraphInput(cy: any, el: HTMLElement, actions: InputActions): () => void {
  const selectionTarget = (element: any) => element?.isEdge() && element.hasClass('contains') ? element.source() : element;
  const interact = () => { actions.interact(); actions.cancelFly(); };
  const pane = el.parentElement!;
  const point = (e: PointerEvent): Point => {
    const rect = pane.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  // Titles, graph primitives, then plates in paint order. The browser tests
  // the real SVG shapes, including overlaps and the current animated transform.
  const hit = (p: Point, isTouch: boolean): TouchTarget<PreviewTarget> | null => {
    let layerHit: TouchTarget<string> | null = null;
    if (pane.querySelector(':scope > .gb-planes')) {
      const rect = pane.getBoundingClientRect();
      const root = pane.getRootNode() as Document | ShadowRoot;
      const stack = root.elementsFromPoint(rect.left + p.x, rect.top + p.y);
      const shape = stack.find((item) => item.hasAttribute('data-gb-layer') && pane.contains(item));
      if (shape) {
        const layer = shape.getAttribute('data-gb-layer')!;
        layerHit = { id: 'layer:' + layer, inspectable: false, value: layer };
        if (shape.localName === 'text') return layerHit;
      }
    }
    const z = cy.zoom(), pan = cy.pan();
    const element = cy.renderer().findNearestElements((p.x - pan.x) / z, (p.y - pan.y) / z, true, isTouch)[0];
    if (element && element.id() !== VIRTUAL_ROOT) {
      const auxiliary = selectionTarget(element).id() === VIRTUAL_ROOT;
      return { id: 'graph:' + element.id(), inspectable: !auxiliary, value: element };
    }
    return layerHit;
  };
  let mouseId: string | undefined;
  const mouseHover = (target: TouchTarget<PreviewTarget> | null) => {
    if (target?.id === mouseId) return;
    mouseId = target?.id;
    actions.interact();
    actions.hover?.(target?.value ?? null);
  };
  const lift = 28;
  let side = 1;
  const probePoint = ({ x, y }: Point): Point => {
    if (y >= lift + PROBE_RADIUS) return { x, y: y - lift };
    // At the top edge swing to the side, keeping the same fingertip clearance.
    const rise = Math.max(0, y - PROBE_RADIUS);
    const across = Math.sqrt(lift * lift - rise * rise);
    const right = pane.clientWidth - PROBE_RADIUS;
    if (x + across > right) side = -1;
    else if (x - across < PROBE_RADIUS) side = 1;
    return { x: Math.max(PROBE_RADIUS, Math.min(right, x + side * across)), y: PROBE_RADIUS };
  };
  const touch = touchGestures<PreviewTarget>({
    interact,
    probePoint,
    cue: point => showTouchCue(pane, point),
    hit: (p) => hit(p, true),
    preview: actions.preview,
    select: target => actions.select(selectionTarget(target), true),
    viewport: () => readViewport(cy),
    move: (view) => cy.viewport(view),
    limits: () => ({ min: cy.minZoom(), max: cy.maxZoom() }),
  });
  const bindings: Array<() => void> = [];
  const onCy = (events: string, handler: (e: any) => void) => {
    cy.on(events, handler); bindings.push(() => cy.off(events, handler));
  };
  const mouseTaps = tapPair();
  onCy('tap', (e) => {
    actions.interact();
    const target = e.target === cy ? null : selectionTarget(e.target);
    if (!target || target.id() === VIRTUAL_ROOT) {
      mouseTaps.clear();
      actions.select(null);
    } else {
      actions.select(target, mouseTaps.matches(e.target.id(), e.renderedPosition));
    }
  });
  onCy('tapstart', actions.cancelFly);
  const on = <K extends keyof HTMLElementEventMap>(name: K, fn: (e: HTMLElementEventMap[K]) => void, capture = false) => {
    pane.addEventListener(name, fn, { capture, passive: false });
    bindings.push(() => pane.removeEventListener(name, fn, capture));
  };
  const captured = new Set<number>();
  let mixedTouch = false;
  // Touch targets retain their starting surface even as fingers cross overlays.
  // A second finger on a control must also cancel the first finger's pending tap.
  const boundary = pane.closest<HTMLElement>('[data-gb-zoom-boundary]:not([data-gb-zoom-boundary] *)');
  const checkOrigins = (e: TouchEvent) => {
    if (captured.size && !mixedTouch && Array.from(e.touches).some(t => !pane.contains(t.target as Node))) {
      mixedTouch = true;
      touch.cancel();
    }
  };
  boundary?.addEventListener('touchstart', checkOrigins, { capture: true, passive: true });
  let gestureZoom: number | undefined;
  // Safari trackpads supply cumulative scale. Touchscreen pinch already has
  // its own two-pointer handler below.
  const gestureStart = (e: Event) => {
    e.preventDefault();
    if (!captured.size) { interact(); gestureZoom = cy.zoom(); }
  };
  const gestureChange = (e: Event) => {
    e.preventDefault();
    if (gestureZoom === undefined || captured.size) return;
    const { scale, clientX, clientY } = e as MouseEvent & { scale: number };
    if (!Number.isFinite(scale) || scale <= 0) return;
    const rect = el.getBoundingClientRect();
    cy.zoom({ level: gestureZoom * scale, renderedPosition: {
      x: Number.isFinite(clientX) ? clientX - rect.left : rect.width / 2,
      y: Number.isFinite(clientY) ? clientY - rect.top : rect.height / 2,
    } });
  };
  const gestureEnd = () => { gestureZoom = undefined; };
  pane.addEventListener('gesturestart', gestureStart, { passive: false });
  pane.addEventListener('gesturechange', gestureChange, { passive: false });
  pane.addEventListener('gestureend', gestureEnd);
  // Each canvas shares a viewport with its overlay labels. A wheel over either
  // surface moves that viewport; toolbars and scrollable panels live outside it.
  on('wheel', (e) => {
    e.preventDefault(); interact();
    if (e.ctrlKey || e.metaKey) {
      if (gestureZoom !== undefined) return;
      const rect = el.getBoundingClientRect();
      cy.zoom({ level: cy.zoom() * Math.exp(-e.deltaY * 0.01),
        renderedPosition: { x: e.clientX - rect.left, y: e.clientY - rect.top } });
    } else cy.panBy({ x: -e.deltaX, y: -e.deltaY });
  });
  on('pointerleave', (e) => { if (e.pointerType !== 'touch') mouseHover(null); });

  let usingTouch = false;
  const useMouse = () => {
    if (usingTouch) { touch.cancel(); usingTouch = false; }
  };
  const stop = (e: Event) => { if (e.cancelable) e.preventDefault(); e.stopImmediatePropagation(); };
  on('pointerdown', (e) => {
    if (e.pointerType !== 'touch') { useMouse(); return; }
    mouseHover(null); usingTouch = true;
    stop(e); mouseTaps.clear();
    captured.add(e.pointerId); pane.setPointerCapture(e.pointerId);
    if (!mixedTouch) touch.down(e.pointerId, point(e));
  }, true);
  on('pointermove', (e) => {
    if (e.pointerType !== 'touch') {
      useMouse();
      if (actions.hover && !e.buttons) mouseHover(hit(point(e), false));
      return;
    }
    if (!captured.has(e.pointerId)) return;
    stop(e); touch.move(e.pointerId, point(e));
  }, true);
  on('pointerup', (e) => {
    if (!captured.delete(e.pointerId)) return;
    stop(e); touch.up(e.pointerId, point(e));
    if (!captured.size) mixedTouch = false;
    if (pane.hasPointerCapture(e.pointerId)) pane.releasePointerCapture(e.pointerId);
  }, true);
  const cancel = () => {
    gestureEnd(); mixedTouch = false; touch.cancel();
    const ids = [...captured]; captured.clear();
    for (const id of ids) if (pane.hasPointerCapture(id)) pane.releasePointerCapture(id);
  };
  on('pointercancel', (e) => { if (captured.has(e.pointerId)) { stop(e); cancel(); } }, true);
  on('lostpointercapture', (e) => { if (captured.has(e.pointerId)) cancel(); }, true);
  // Native touch events are separate from pointer events. Keep Cytoscape from
  // also dragging/selecting; preventing default also suppresses compatibility clicks.
  for (const name of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) on(name, stop, true);
  on('contextmenu', (e) => { if (captured.size || e.pointerType === 'touch') stop(e); }, true);
  const previousTouchAction = pane.style.touchAction;
  pane.style.touchAction = 'none';
  const win = el.ownerDocument.defaultView;
  win?.addEventListener('blur', cancel);
  return () => {
    touch.dispose();
    boundary?.removeEventListener('touchstart', checkOrigins, true);
    pane.removeEventListener('gesturestart', gestureStart);
    pane.removeEventListener('gesturechange', gestureChange);
    pane.removeEventListener('gestureend', gestureEnd);
    bindings.forEach((off) => off());
    win?.removeEventListener('blur', cancel);
    for (const id of captured) if (pane.hasPointerCapture(id)) pane.releasePointerCapture(id);
    captured.clear(); pane.style.touchAction = previousTouchAction;
  };
}
