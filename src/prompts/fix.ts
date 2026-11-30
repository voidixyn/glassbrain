import * as repair from '../diagnostics/repair';
import { repairSources } from '../diagnostics/repair-source';
import { groupBy, type Conflict, type FixResult, type FixTemplates, type Repair } from '../diagnostics/findings';
import { each, list, literal, plain } from '../diagnostics/markdown';
import { diagnosticsText } from './lint';
import { actionLines, fixSummary } from '../diagnostics/report';

export function fixText(plan: FixResult, pass: string, applied = false) {
  const { errors, warnings, info, unresolved, changes, additional } = fixSummary(plan, graphFixText);
  const status = passText(pass, applied, plan.changed, errors, warnings);
  const diagnostics = diagnosticsText(plan.before, (level, code) => previewText(changes(level, code)));
  const extra = each(additional, lines => `- **${lines[0].code}**\n${bullets(lines, '  ')}`);
  const open = each(unresolved, f => `- **${plain(f.code)}** ${literal(f.message)}`);
  return `# Graph lint (fix)
${status}
Recheck: ${errors} errors · ${warnings} warnings · ${info} info.
${diagnostics}${section('Changes needed by the repairs', extra)}${section('Unresolved', open)}
`;
}

// Each action describes the actual edit to the derived pass. Null means manual review.
export const graphFixText = {
  error: {
    schema: { apply: repairSources, text: schemaText },
    'multiple-roots': {
      apply: repair.joinRoots,
      text: ({ id, roots }) => `Create a common root ${literal(id)} over ${list(roots)} in their existing order.`,
    },
    'parent-error': {
      apply: repair.repairPlacement,
      text: change => 'from' in change
        ? `Rename reserved \`contains\` on ${literal(change.from)} → ${literal(change.to)} to \`references\`. Keep its original kind in ${literal(change.key)}.`
        : conflictText(change),
    },
    'field-conflict': { apply: repair.preserveConflict, text: conflictText },
    'children-conflict': { apply: repair.preserveConflict, text: conflictText },
    'duplicate-id': null,
    'dangling-edge': {
      apply: repair.addEndpoint,
      text: ({ id }) => `Add a reference-only node ${literal(id)} for the missing endpoint.`,
    },
  },
  warn: {
    schema: { apply: repair.removeRetiredOptions, text: schemaText },
    'bad-structure': { apply: repair.groupChildren, text: groupText },
    'too-many-children': { apply: repair.groupChildren, text: groupText },
    'uncolored-kind': {
      apply: repair.fillPalette,
      text: ({ kind, color }) => `${literal(kind)} → ${literal(color)}.`,
    },
    'fragmented-kinds': null,
    'duplicate-edge': {
      apply: repair.mergeEdges,
      text: ({ from, to, kind, count, field }) => {
        const relation = kind === undefined ? '' : ' · ' + literal(kind);
        const retained = field ? ` Keep all source records in ${literal(field)}.` : '';
        return `Merge ${count} copies of ${literal(from)} → ${literal(to)}${relation}.${retained}`;
      },
    },
  },
  info: {
    'bad-structure': null,
    'too-many-children': null,
    'fragmented-kinds': null,
    'similar-colors': null,
    'missing-leaf-descriptions': null,
  },
} satisfies FixTemplates;

export function repairText(actions: Repair[]) {
  const groups = groupBy(actionLines(actions, graphFixText), line => line.code);
  return Object.fromEntries([...groups].map(([code, lines]) => [code, lines.map(line => line.text)]));
}

function groupText({ parent, id, members }: Extract<Repair, { code: 'too-many-children' | 'bad-structure' }>) {
  return `Create ${literal(id)} under ${literal(parent)} with children ${list(members)} in that order.`;
}

function conflictText({ id, evidence, field }: Conflict) {
  return `Use the parser's first consistent placement or value for ${literal(id)}. Save ${literal(evidence)} in ${literal(field)}.`;
}

function passText(pass: string, applied: boolean, changed: boolean, errors: number, warnings: number) {
  if (errors) return 'Apply blocked.';
  if (!changed && warnings) return 'Review the remaining warnings. No automatic edits available.';
  if (!changed) return 'No changes needed.';
  const verb = applied ? 'Created' : 'Apply creates';
  return `${verb} ${literal(pass)}. Compare the new pass with its source and edit either version.`;
}

const bullets = (lines: { text: string }[], indent: string) => each(lines, line => `${indent}- ${line.text}`);
const section = (heading: string, body: string) => body ? `\n## ${heading}\n${body}` : '';
const previewText = (lines: { text: string }[]) => lines.length ? `  - Fix plan\n${bullets(lines, '    ')}` : '';

function schemaText(change: Extract<Repair, { code: 'schema' }>) {
  switch (change.op) {
    case 'set': {
      const path = literal(change.path + '.' + change.key);
      const value = literal(JSON.stringify(change.value));
      const original = change.saved ? ` Preserve its previous value in ${literal(change.saved)}.` : '';
      return `Set ${literal(change.file)} ${path} to ${value}.${original}`;
    }
    case 'keep': return `Keep the declared ${literal(change.key)} at ${literal(change.file)} ${literal(change.path)}. Save its alternate value in ${literal(change.field)}.`;
    case 'remove': return `Remove retired ${literal(change.key)} from ${literal(change.id)}.`;
    case 'move': return `Move ${list(change.fields)} to the top level of node ${literal(change.id)}.`;
  }
}
