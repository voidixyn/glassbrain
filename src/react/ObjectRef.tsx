'use client';
import type { ReactNode } from 'react';

export function NodeDot({ color }: { color?: string }) {
  return <i aria-hidden="true" className="gb-dot" style={{ background: color }}/>;
}

/** One object reference, interactive when a destination is available. */
export function ObjectRef({ mark, name, sub, onPick, title }: {
  mark: ReactNode; name: ReactNode; sub?: string; onPick?: () => void; title?: string;
}) {
  const label = <span className="gb-ref-label">{name}</span>;
  const body = <><span className="gb-ref-mark" aria-hidden="true">{mark}</span>{sub
    ? <span className="gb-ref-main">{label}<span className="gb-ref-sub">{sub}</span></span>
    : label}</>;
  return onPick ? <button type="button" className="gb-ref gb-ref-link" title={title} onClick={onPick}>{body}</button>
    : <span className="gb-ref gb-ref-static">{body}</span>;
}
