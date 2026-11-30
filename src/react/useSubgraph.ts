import { useMemo } from 'react';
import { EMPTY_MODEL, originsOf } from '../model';
import { layerView } from '../layers';
import { defaultProfile } from '../profile';
import { diffModels } from '../diff';
import { projectSubgraph, subgraphFloors, withFloorMembership } from '../subgraph';
import type { GraphView } from '../view';
import type { GraphCanvasProps } from './GraphCanvas';

/** Both sides cross the same boundary independently. The original models stay
 * available for navigation, validation and editing, including cross-boundary edges. */
export function useSubgraph(props: GraphCanvasProps, view: GraphView) {
  const base = props.profile ?? defaultProfile;
  const before = props.diff?.before ?? props.compareWith?.model;
  const after = props.diff?.after ?? props.editModel ?? props.model;
  const active = !!(view.subtree || view.origins?.length);
  const options = props.diff?.options ?? props.compareWith?.options;
  const key = props.diff?.options ? props.diff.options.key : options?.key ?? props.matchKey;
  const priorRoot = useMemo(() => {
    const root = view.subtree && after.index.get(view.subtree);
    if (!before || !root) return view.subtree;
    if (props.diff) {
      if (props.diff.resolved.get(root.id) === root.id) return root.id;
      for (const [old, now] of props.diff.resolved) if (now === root.id) return old;
      return undefined;
    }
    if (!key) return root.id;
    const identity = key(root);
    return before.nodes.find(n => key(n) === identity)?.id;
  }, [after, before, props.diff, key, view.subtree]);
  const current = useMemo(() => projectSubgraph(after, view), [after, view.subtree, view.origins]);
  const previous = useMemo(() => {
    if (view.subtree && !priorRoot && before) return EMPTY_MODEL;
    return before && projectSubgraph(before, { subtree: priorRoot, origins: view.origins });
  }, [before, priorRoot, view.subtree, view.origins]);
  const colors = useMemo(() => base.layerColors ?? base.layers.map(l => l.color ?? ''), [base.layerColors, base.layers]);
  const structural = base.structuralLayers ?? base.layers.length <= 1;
  const now = useMemo(() => structural ? subgraphFloors(current, colors) : null, [current, structural, colors]);
  const past = useMemo(() => structural && previous ? subgraphFloors(previous, colors) : null, [previous, structural, colors]);
  const profile = useMemo(() => {
    if (!now) return base;
    const ids = new Set(now.layers.map(l => l.id));
    const layers = now.layers.concat((past?.layers ?? []).filter(l => !ids.has(l.id)));
    return { ...base, layers: layers.length ? layers : defaultProfile.layers };
  }, [base, now, past]);
  const delta = useMemo(() => {
    if (!previous) return null;
    if (!active && props.diff) {
      if (!now || !past) return props.diff;
      const membership = new Map([...past.layerOf, ...now.layerOf]);
      return { ...props.diff, before: past.model, after: now.model, model: withFloorMembership(props.diff.model, membership) };
    }
    return diffModels(past?.model ?? previous, now?.model ?? current,
      { labels: props.diff?.labels, ignore: props.diff?.ignore, ...options, key });
  }, [previous, active, props.diff, options, key, past, now, current]);
  const model = useMemo(() => {
    if (delta) return delta.model;
    if (!now) return active || view.flow ? current : props.model;
    const { model, anchor } = now;
    return layerView(model, view.flow || view.planes === false ? undefined : anchor);
  }, [delta, props.model, active, current, now, view.planes, view.flow]);
  const origins = useMemo(() => [...new Set([...(props.sourceFiles ?? []), ...originsOf(after), ...(before ? originsOf(before) : [])])].sort(), [props.sourceFiles, after, before]);
  return { active, before, after, current, model, delta, profile, origins };
}
