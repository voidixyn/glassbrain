// Plan a complete derived pass. Both entry points re-lint the exact serialized candidate.
import { buildModel, type GraphModel, type GraphNode, type GraphEdge } from '../src/model';
import { parseSources, toPhysical } from '../src/profile';
import { groupBy, type Repair } from '../src/diagnostics/findings';
import { multipleRoots } from '../src/tree';
import { analyzeShape, FANOUT_WARN, SHAPE_WARN } from '../src/diagnostics/shape';
import { graphFixText } from '../src/prompts/fix';
import { inspectGraph, inspectProfile, profileFromJson } from './model';
import { checkGraph, type Finding } from './checks';

export function nextFixPass(base: string, names: string[]) {
  const number = /^(\d+)-(.+)$/.exec(base);
  const stem = base.replace(/\.json$/i, '') || 'graph';
  if (number) {
    const max = names.reduce((n, name) => Math.max(n, Number(/^(\d+)-/.exec(name)?.[1] ?? 0)), Number(number[1]));
    return (max + 1) + '-' + number[2] + '-fix';
  }
  let name = stem + '-fix';
  for (let i = 2; names.includes(name); i++) name = stem + '-fix-' + i;
  return name;
}

export function planFix(model: GraphModel, profile: Record<string, unknown> | null, title: string, before: Finding[], sources?: { origin: string; text: string }[]) {
  const { error, warn } = graphFixText;
  const actions: Repair[] = [];
  const note = (action: Repair) => actions.push(action);
  const settings = { ...profile };
  const blocked = (remaining: Finding[]) => ({ before, actions, remaining, changed: false, graph: null, profile: settings });
  let findings = before;
  if (sources && before.some(f => f.code === 'schema' && f.level === 'error')) {
    const changes: Repair[] = [];
    const recovered = error.schema.apply(sources, changes);
    if (!recovered) return blocked(before);
    if (changes.length) {
      const derived = profileFromJson('fix', settings);
      model = parseSources(recovered, derived);
      const repaired = inspectGraph(model, derived, recovered, { where: title });
      // Metadata is outside the graph records. Keep its diagnostics.
      findings = [...before.filter(f => f.code === 'schema' && /(^|[/\\])_(profile|layout)\.json$/.test(f.where)), ...repaired];
      actions.push(...changes);
    }
  }
  let nodes = new Map(model.nodes.map(n => [n.id, { ...n, data: { ...n.data } } as GraphNode]));
  let edges: GraphEdge[] = model.edges.map(e => ({ ...e, data: { ...e.data } }));
  const snapshot = () => ({ name: title, ...toPhysical(buildModel([...nodes.values()], edges)) });
  const unreadable = findings.some(f => f.code === 'schema' && f.level === 'error');
  if (unreadable || (!nodes.size && !edges.length) || model.duplicateIds?.length) return blocked(findings);
  for (const f of findings) {
    if (f.code === 'field-conflict' || f.code === 'children-conflict' || f.code === 'parent-error' && f.node) {
      // Native composition deterministically chooses the first declaration/placement
      // and breaks cycles. Store its conflicting evidence on the affected node.
      const n = f.node && nodes.get(f.node);
      if (!n) return blocked(before);
      note({ code: f.code, ...error[f.code].apply({ node: n, evidence: f.message }) });
    }
  }
  warn.schema.apply(settings, note);
  for (const e of edges) {
    for (const id of [e.source, e.target]) if (!nodes.has(id)) {
      error['dangling-edge'].apply(nodes, id);
      note({ code: 'dangling-edge', id });
    }
    if (e.kind === 'contains') {
      note({ code: 'parent-error', ...error['parent-error'].apply({ edge: e }) });
    }
  }

  // Missing endpoints created above can also introduce roots.
  const roots = multipleRoots(nodes.values());
  if (roots.length) note({ code: 'multiple-roots', ...error['multiple-roots'].apply(nodes, roots, title) });

  edges = warn['duplicate-edge'].apply(edges, note);
  const measure = (tree: Map<string, GraphNode>) => {
    const candidate = buildModel([...tree.values()], edges);
    const shape = analyzeShape(candidate.nodes);
    type StructuralWarning = Finding & { node: string; code: 'too-many-children' | 'bad-structure' };
    const warnings = checkGraph(candidate, profileFromJson('fix', settings), { where: title, shape })
      .filter((f): f is StructuralWarning => f.level === 'warn' && !!f.node && (f.code === 'too-many-children' || f.code === 'bad-structure'));
    const branches = new Map(shape.branches.map(b => [b.parent, b]));
    // Only actionable findings incur a cost, in units of their warning threshold.
    const warningCost = warnings.reduce((sum, f) => {
      const b = branches.get(f.node)!;
      const ratio = f.code === 'too-many-children' ? b.pressure / FANOUT_WARN : b.branchScore / SHAPE_WARN;
      return sum + ratio;
    }, 0);
    return { shape, branches, warnings, warningCost };
  };
  let current = measure(nodes);
  while (current.warnings.length) {
    const previous = nodes;
    for (const finding of current.warnings) {
      const code = finding.code;
      const branch = current.branches.get(finding.node)!;
      const trial = new Map(nodes);
      const kids = branch.children.map(id => ({ ...nodes.get(id)! })).sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
      for (const child of kids) trial.set(child.id, child);
      const groups = warn[code].apply(nodes.get(branch.parent)!, kids, branch, code === 'too-many-children', trial, current.shape);
      if (!groups.length) continue;
      const next = measure(trial);
      // A proposal that only transfers pressure to a different fork can be worse.
      // Each moved descendant incurs another step relative to the parent's whole subtree.
      const moved = groups.flatMap(g => g.members).reduce((sum, id) => sum + current.shape.subtreeSize(id), 0);
      const extraStep = moved / current.shape.subtreeSize(branch.parent);
      if (current.warningCost - next.warningCost <= extraStep) continue;
      nodes = trial;
      current = next;
      for (const group of groups) note({ code, parent: branch.parent, ...group });
      break;
    }
    if (nodes === previous) break;
  }
  warn['uncolored-kind'].apply(nodes, settings, note);
  const graph = snapshot();
  const output = [{ origin: 'graph.json', text: JSON.stringify(graph) }];
  const derived = profileFromJson('fix', settings);
  const remaining = [...inspectProfile(settings), ...inspectGraph(parseSources(output, derived), derived, output, { where: title })];
  if (remaining.some(f => f.level === 'error')) return blocked(remaining);
  return { before, actions, remaining, changed: actions.length > 0, graph, profile: settings };
}
export type FixPlan = ReturnType<typeof planFix>;
