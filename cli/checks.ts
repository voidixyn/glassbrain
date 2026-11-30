import type { GraphModel } from '../src/model';
import type { GraphProfile } from '../src/profile';
import { childrenMap, deriveLayers } from '../src/layers';
import { graphLintText } from '../src/prompts/lint';
import type { Context } from '../src/diagnostics/checks';
import { analyzeShape, type ShapeAnalysis } from '../src/diagnostics/shape';
import { levels, type Finding, type PaletteTarget } from '../src/diagnostics/findings';

export type { Finding, Level } from '../src/diagnostics/findings';

export interface CheckOptions {
  shape?: ShapeAnalysis;
  paletteTarget?: PaletteTarget;
  prefix?: string;
  where: string;
  quality?: boolean;
}

/** Run every rule, tag the findings, and order them error → warn → info (rules keep their order inside a level). */
export function checkGraph(model: GraphModel, profile: GraphProfile, opts: CheckOptions): Finding[] {
  const children = childrenMap(model);

  let shape = opts.shape;
  const ctx: Context = {
    paletteTarget: opts.paletteTarget,
    prefix: opts.prefix ?? '',
    shape: () => shape ??= analyzeShape(model.nodes),
    model,
    profile,
    index: model.index,
    children,
    layers: deriveLayers(model),
    labelOf: (id) => model.index.get(id)?.label ?? id,
  };
  const out: Finding[] = [];
  for (const level of levels) {
    if (opts.quality === false && level !== 'error') continue;
    for (const [code, rule] of Object.entries(graphLintText[level])) {
      if (!('check' in rule)) continue;
      // Recursive shape measurements require valid containment.
      if (code === 'bad-structure' && out.some(f => f.code === 'parent-error' && f.node)) continue;
      for (const issue of rule.check(ctx)) {
        out.push({
          ...issue, code, level: issue.level ?? level,
          scope: issue.where ? undefined : opts.prefix ? 'version' : 'graph',
          where: issue.where ? (opts.prefix ?? '') + issue.where : opts.where,
        } as Finding);
      }
    }
  }
  return out.sort((a, b) => levels.indexOf(a.level) - levels.indexOf(b.level));
}
