'use client';
import { useEffect, useRef, type ComponentPropsWithoutRef } from 'react';

/** The canvas handles graph zoom. Elsewhere in the viewer, keep pinch from
 * magnifying the page while leaving ordinary scrolling and keyboard zoom alone. */
export function ZoomBoundary(props: ComponentPropsWithoutRef<'div'>) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    if (el.parentElement?.closest('[data-gb-zoom-boundary]')) return;
    const controller = new AbortController();
    const options = { passive: false, capture: true, signal: controller.signal };
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    const prevent = (e: Event) => e.preventDefault();
    el.addEventListener('wheel', wheel, options);
    el.addEventListener('touchstart', e => {
      if (e.touches.length > 1 && Array.from(e.touches).every(t => el.contains(t.target as Node))) e.preventDefault();
    }, options);
    // WebKit also delivers native trackpad pinch as gesture events.
    el.addEventListener('gesturestart', prevent, options);
    el.addEventListener('gesturechange', prevent, options);
    return () => controller.abort();
  }, []);
  return <div {...props} data-gb-zoom-boundary="" ref={ref} />;
}
