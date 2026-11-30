'use client';
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

export function updateScrollFades(el: HTMLElement) {
  const horizontal = el.dataset.gbScroll === 'x';
  const offset = horizontal ? el.scrollLeft : el.scrollTop;
  const size = horizontal ? el.clientWidth : el.clientHeight;
  const extent = horizontal ? el.scrollWidth : el.scrollHeight;
  el.toggleAttribute('data-fade-start', size > 0 && offset > 1);
  el.toggleAttribute('data-fade-end', size > 0 && extent - size - offset > 1);
}

/** Fade only the ends with more content. Observe both boxes so expanding a list
 * or resizing its viewport updates the hint even without a scroll event. */
export function ScrollArea({ axis = 'y', className, viewportRef, children, ...props }: {
  axis?: 'x' | 'y'; className: string; viewportRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode; 'aria-hidden'?: boolean; tabIndex?: number;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const viewport = viewportRef ?? ownRef;
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const measure = () => updateScrollFades(el);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(content.current!);
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, [axis, viewport]);
  return <div className={className} data-gb-scroll={axis} ref={viewport} {...props}>
    <div className="gb-scroll-content" ref={content}>{children}</div>
  </div>;
}
