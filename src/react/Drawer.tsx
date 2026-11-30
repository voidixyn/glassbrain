'use client';
import { createContext, useContext, useEffect, useRef, useState,
  type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { useStrings } from './i18n';

const DEFAULT = 45, EXPANDED = 85;
const TAP_SLOP = 5;
const RELEASE_SAMPLE_MS = 80, PROJECTION_MS = 180;

interface Drag {
  id: number;
  x: number;
  y: number;
  start: number;
  available: number;
  moved: boolean;
  handleTap: boolean;
  samples: { time: number; y: number }[];
}

function withinTap(drag: Drag, e: PointerEvent<HTMLDivElement>) {
  return Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= TAP_SLOP;
}

function heightAt(drag: Drag, y: number) {
  return Math.max(0, Math.min(EXPANDED, drag.start + (drag.y - y) * 100 / drag.available));
}
const Sheet = createContext<{
  drawer: RefObject<HTMLDivElement | null>;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
} | null>(null);

/** Retain the last inspector during the exit animation. Its sheet height belongs to this
 * open session, so navigating between objects or forms keeps the same reading space. */
export function Drawer({ children }: { children: ReactNode }) {
  const drawer = useRef<HTMLDivElement>(null);
  const last = useRef(children);
  if (children) last.current = children;
  const open = !!children;
  const [gone, setGone] = useState(!open);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (open) { drawer.current?.style.removeProperty('--gb-sheet-exit-height'); setGone(false); return; }
    const timer = setTimeout(() => { setGone(true); setExpanded(false); }, 200);
    return () => clearTimeout(timer);
  }, [open]);
  const content = children || (gone ? null : last.current);
  if (!content) return null;
  return <div ref={drawer} className={'gb-drawer gb-glass gb-raised gb-round' + (open ? '' : ' is-closing')}
    style={{ '--gb-sheet-height': (expanded ? EXPANDED : DEFAULT) + '%' } as CSSProperties}>
    <Sheet.Provider value={{ drawer, expanded, setExpanded }}>{content}</Sheet.Provider>
  </div>;
}

export function SheetHeader({ onDismiss, children }: { onDismiss: () => void; children: ReactNode }) {
  const sheet = useContext(Sheet);
  const t = useStrings();
  const drag = useRef<Drag | null>(null);
  const drawerRef = sheet?.drawer;
  const reset = (el: HTMLElement) => {
    drag.current = null;
    delete el.dataset.dragging;
    el.style.removeProperty('--gb-sheet-drag');
  };
  useEffect(() => {
    const el = drawerRef?.current;
    return () => { if (el && drag.current) reset(el); };
  }, [drawerRef]);
  const handle = useRef<HTMLDivElement>(null);
  if (!sheet) return <div className="gb-dh">{children}</div>;
  const step = (up: boolean) => {
    if (up || sheet.expanded) sheet.setExpanded(up);
    else onDismiss();
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    const el = sheet.drawer.current;
    if (!el || !e.isPrimary || e.button !== 0 || drag.current) return;
    const target = e.target as Element;
    if (!handle.current?.offsetWidth || target.closest('button, a, input, select, textarea, [contenteditable="true"], [role="button"]')) return;
    const available = el.parentElement!.clientHeight;
    if (!available) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, available,
      samples: [{ time: e.timeStamp, y: e.clientY }],
      start: el.getBoundingClientRect().height * 100 / available, moved: false, handleTap: handle.current.contains(target) };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current, el = sheet.drawer.current;
    if (!d || !el || d.id !== e.pointerId) return;
    d.samples = d.samples.filter(s => e.timeStamp - s.time <= RELEASE_SAMPLE_MS);
    d.samples.push({ time: e.timeStamp, y: e.clientY });
    if (!d.moved && withinTap(d, e)) return;
    d.moved = true;
    el.dataset.dragging = '';
    el.style.setProperty('--gb-sheet-drag', heightAt(d, e.clientY) + '%');
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current, el = sheet.drawer.current;
    if (!d || !el || d.id !== e.pointerId) return;
    reset(el);
    if (e.type !== 'pointerup') return;
    if (!d.moved && withinTap(d, e)) {
      if (d.handleTap) sheet.setExpanded(!sheet.expanded);
      return;
    }
    const height = heightAt(d, e.clientY);
    const sample = d.samples.find(s => e.timeStamp - s.time <= RELEASE_SAMPLE_MS);
    const velocity = sample && e.timeStamp > sample.time ? (sample.y - e.clientY) / (e.timeStamp - sample.time) : 0;
    // Project the release toward a detent. Limit momentum to one detent's travel.
    const travel = velocity * PROJECTION_MS * 100 / d.available;
    const projected = height + Math.max(-DEFAULT, Math.min(DEFAULT, travel));
    if (projected < DEFAULT / 2) {
      el.style.setProperty('--gb-sheet-exit-height', height + '%');
      // A form may dismiss back to a detail panel in the same sheet.
      requestAnimationFrame(() => { if (!el.classList.contains('is-closing')) el.style.removeProperty('--gb-sheet-exit-height'); });
      onDismiss();
    } else sheet.setExpanded(projected > (DEFAULT + EXPANDED) / 2);
  };
  return <div className="gb-dh" onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
    <div ref={handle} className="gb-sheet-handle" role="separator" tabIndex={0} aria-orientation="horizontal" aria-label={t.resizeDetails}
      aria-valuemin={0} aria-valuemax={EXPANDED} aria-valuenow={sheet.expanded ? EXPANDED : DEFAULT}
      onKeyDown={e => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp'); }
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) sheet.setExpanded(!sheet.expanded); }
      }}/>
    {children}
  </div>;
}
