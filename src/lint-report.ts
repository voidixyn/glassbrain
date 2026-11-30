import type { GraphChecks } from './profile';
import { groupBy, levels } from './diagnostics/findings';
import { lintText } from './prompts/lint';
import { literal, plain } from './diagnostics/markdown';

/** Keep domain findings independent of CLI lint policy, even when rule codes coincide. */
export function checksText({ lint, review }: GraphChecks, lintReport?: string): string {
  const graphLint = lintReport ?? lintText(lint.map(i => ({ ...i, code: i.kind, node: i.nodeId })));
  if (!review) return graphLint;
  const lines = [`# Data review (${review.length})`];
  for (const level of levels) {
    const rows = review.filter(i => i.level === level);
    if (!rows.length) continue;
    lines.push(`## ${level[0].toUpperCase() + level.slice(1)} (${rows.length})`);
    for (const [kind, issues] of groupBy(rows, i => i.kind)) {
      const label = issues[0].group;
      lines.push(`- **${plain(kind)}** (${issues.length})` + (label && label !== kind ? ' — ' + plain(label) : ''));
      for (const issue of issues) {
        const location: string[] = [];
        if (issue.nodeId !== undefined) location.push('Node ID ' + literal(issue.nodeId));
        if (issue.edge) location.push('Edge ' + literal(issue.edge.source) + ' → ' + literal(issue.edge.target));
        if (issue.where) location.push(literal(issue.where));
        lines.push('  - ' + (location.length ? location.join(', ') + ' — ' : '') + plain(issue.message));
        if (issue.fix) lines.push('    - ' + plain(issue.fix));
      }
    }
  }
  return lines.join('\n') + '\n\n' + graphLint;
}
