import { list } from './markdown';
import { groupBy, levels, type Evidence, type FactsByCode, type FindingCode, type LintRule,
  type FixResult, type FixTemplates, type Level, type LintTemplates, type Repair, type RepairFor, type ReportFinding } from './findings';

/** Keep known codes in template order. Hosts may supply additional codes and raw source messages. */
export function sections(table: LintTemplates, findings: ReportFinding[]) {
  return levels.map(level => {
    const rows = findings.filter(row => row.level === level);
    const groups = groupBy(rows, row => row.code);
    const templates = table[level];
    const codes = new Set([...Object.keys(templates), ...groups.keys()]);
    return {
      level, heading: level[0].toUpperCase() + level.slice(1), count: rows.length,
      groups: [...codes].flatMap(code => {
        const entries = groups.get(code);
        if (!entries) return [];
        const text = Object.hasOwn(templates, code) ? renderRule(templates, code as FindingCode, entries) : '';
        return [{ code, count: entries.length, text, sources: entries.filter(row => !row.facts) }];
      }),
    };
  });
}

function renderRule<K extends FindingCode>(templates: Partial<{ [C in FindingCode]: LintRule<C> }>, code: K, rows: ReportFinding[]) {
  const evidence = rows.filter((row): row is Evidence<K> => row.code === code && row.facts !== undefined);
  const text = templates[code]?.text;
  if (typeof text === 'string') return text;
  if (!text || !evidence.length) return '';
  const nodeIds = [...new Set(evidence.flatMap(row => row.node === undefined ? [] : [row.node]))];
  return text({ rows: evidence, nodeIds: list(nodeIds) }).trimEnd();
}

export function duplicateBatches(edges: FactsByCode['duplicate-edge'][]) {
  return [...groupBy(edges, e => JSON.stringify([e.differing, e.count, e.files])).values()]
    .sort((a, b) => Number(b[0].differing) - Number(a[0].differing))
    .map(group => ({
      ...group[0], size: group.length, redundant: group.length * (group[0].count - 1),
      sources: [...groupBy(group, e => e.source)].map(([id, outgoing]) => ({
        id, kinds: [...groupBy(outgoing, e => JSON.stringify(e.kind ?? null)).values()],
        differences: outgoing.flatMap(edge => (edge.differences ?? []).map(d => ({ ...d, edge }))),
      })),
    }));
}

interface ChangeLine { level: Level; code: string; text: string }

export function actionLines(actions: Repair[], table: FixTemplates): ChangeLine[] {
  const sectionFor = new Map(levels.flatMap(level => Object.entries(table[level]).filter(([, rule]) => rule).map(([code]) => [code, level] as const)));
  type ActionText = { [C in Repair['code']]: { text: (action: RepairFor<C>) => string } };
  function render<K extends Repair['code']>(code: K, action: RepairFor<K>, level: Level) {
    const templates = table[level] as Partial<ActionText>;
    return templates[code]!.text(action);
  }
  return actions.map(action => {
    // Schema checks can flag either invalid data or a retired profile option.
    const level = action.code === 'schema' ? action.level : sectionFor.get(action.code)!;
    return { level, code: action.code, text: render(action.code, action, level) };
  });
}

export function fixSummary(plan: FixResult, table: FixTemplates) {
  const lines = actionLines(plan.actions, table);
  const key = (level: Level, code: string) => level + '/' + code;
  const source = new Set(plan.before.map(f => key(f.level, f.code)));
  const actions = groupBy(lines, line => key(line.level, line.code));
  const additional = [...actions].filter(([id]) => !source.has(id)).map(([, group]) => group);
  return {
    errors: plan.remaining.filter(f => f.level === 'error').length,
    warnings: plan.remaining.filter(f => f.level === 'warn').length,
    info: plan.remaining.filter(f => f.level === 'info').length,
    unresolved: plan.remaining.filter(f => f.level !== 'info'),
    changes: (level: Level, code: string) => actions.get(key(level, code)) ?? [],
    additional,
  };
}
