'use client';
import { createContext, useContext } from 'react';
import { edgeKindClass } from '../elements';
import { arrowOf, type Arrow } from '../paint';
import type { GraphProfile } from '../profile';
import { themeColor, type GraphTheme } from '../style';

interface Stroke { dash: string; head: Arrow; tail: Arrow }
const plain: Stroke = { dash: 'solid', head: 'none', tail: 'none' };
type MarkOf = (kind?: string) => { stroke: Stroke; color: string; scale: number };
export const EdgeMarks = createContext<MarkOf>(() => ({ stroke: plain, color: 'currentColor', scale: 1 }));

/** Resolve the same mark for every reference to an edge kind, including removed edges in the comparison pane. */
export function edgeMarksFor(profile: GraphProfile, theme: GraphTheme, cy: any, mirror: () => any): MarkOf {
  const marks = new Map<string, ReturnType<MarkOf>>();
  return (kind = '') => {
    const cached = marks.get(kind);
    if (cached) return cached;
    const selector = '.' + edgeKindClass(kind || 'plain');
    const sample = (graph: any) => graph && !graph.destroyed() && graph.edges(selector)[0];
    const edge = sample(cy) || sample(mirror());
    const palette = profile.edgePalette[kind];
    const mark = {
      stroke: edge ? { dash: edge.pstyle('line-style').value, head: arrowOf(edge.pstyle('target-arrow-shape').value),
        tail: arrowOf(edge.pstyle('source-arrow-shape').value) } : plain,
      color: palette ? themeColor(theme, palette) : theme.edge,
      scale: profile.edgeWidth[kind] ?? 1,
    };
    if (edge) marks.set(kind, mark);
    return mark;
  };
}

const DASH: Record<string, string | undefined> = { dashed: '4 2.5', dotted: '0.1 3' };

export function EdgeMark({ kind, off, reverse }: { kind?: string; off?: boolean; reverse?: boolean }) {
  const { color, stroke, scale } = useContext(EdgeMarks)(kind);
  const head = reverse ? stroke.tail : stroke.head, tail = reverse ? stroke.head : stroke.tail;
  const sw = 1.8 * (1 + 0.3 * Math.log2(scale));
  const x1 = tail === 'triangle' ? 6 : 2, x2 = head === 'triangle' ? 18 : 22;
  return (
    <svg aria-hidden="true" className="gb-lg-mark" viewBox="0 0 24 12" width={24} height={12} opacity={off ? 0.35 : 1}>
      <line x1={x1} y1={6} x2={x2} y2={6} stroke={color} strokeWidth={sw}
        strokeLinecap={stroke.dash === 'dotted' ? 'round' : undefined} strokeDasharray={DASH[stroke.dash]} />
      {head === 'triangle' && <polygon points="17,2.5 23,6 17,9.5" fill={color} />}
      {tail === 'triangle' && <polygon points="7,2.5 1,6 7,9.5" fill={color} />}
      {head === 'tee' && <path d="M22,2.5 V9.5" stroke={color} strokeWidth={1.8} />}
      {tail === 'tee' && <path d="M2,2.5 V9.5" stroke={color} strokeWidth={1.8} />}
    </svg>
  );
}
