import * as checks from '../diagnostics/checks';
import type { Evidence, Level, LintTemplates, ReportFinding } from '../diagnostics/findings';
import { duplicateBatches, sections } from '../diagnostics/report';
import { codeBlock, each, list, literal, nextLine, plain } from '../diagnostics/markdown';

export function lintText(findings: ReportFinding[], versions = 1) {
  const scope = versions > 1 ? `${versions} versions checked. Quality warnings apply to the latest version.\n` : '';
  return `# Graph lint
${scope}${diagnosticsText(findings)}
`;
}

export const graphLintText = {
  error: {
    schema: {
      check: checks.schemaFields,
      text: ({ rows }) => `Invalid graph or profile fields.
${each(rows, schemaText)}`,
    },
    'multiple-roots': {
      check: checks.singleRoot,
      text: ({ rows }) => `Each nonempty pass needs one root.
${each(rows, ({ facts, where, scope }) => `  - Root IDs${location(where, scope)}: ${list(facts.roots)}.`)}
  - Place each extra root under its intended parent's children.`,
    },
    'parent-error': {
      check: checks.placements,
      text: ({ rows }) => `Invalid parent–child placement.
${each(rows, placementText)}`,
    },
    'field-conflict': { text: `A node field has conflicting values.` },
    'children-conflict': { text: `Child lists disagree.` },
    'duplicate-id': {
      check: checks.conflictingDefinition,
      text: ({ rows }) => `Conflicting definitions share a node ID.
${each(rows, definitionText)}
  - Merge the definitions or assign distinct IDs and update their edges.`,
    },
    'dangling-edge': {
      check: checks.danglingEdge,
      text: ({ rows }) => `An edge references a missing node.
${each(rows, endpointText)}
  - Add the missing node or correct the endpoint ID.`,
    },
  },
  warn: {
    schema: { text: `Invalid graph or profile fields.` },
    'bad-structure': {
      check: checks.unevenBranches,
      text: ({ nodeIds }) => `Sibling subtrees differ in shape or node kind.
  - Parent node IDs: ${nodeIds}
  - Review each parent's children. Group siblings that share a subject.`,
    },
    'too-many-children': {
      check: checks.tooManyChildren,
      text: ({ nodeIds }) => `These parents have many choices across their child branches.
  - Parent node IDs: ${nodeIds}
  - Group related children. Keep natural collections and major sections together.`,
    },
    'uncolored-kind': {
      check: checks.uncoloredKind,
      text: ({ rows }) => `Some node kinds lack a color.
${each(rows, paletteText)}
  - Assign each listed kind a color.`,
    },
    'fragmented-kinds': {
      check: checks.fragmentedKinds,
      text: ({ rows }) => `Kinds are fragmented across small categories.
${each(rows, kindText)}
  - Merge synonymous kinds and keep distinct meanings.`,
    },
    'duplicate-edge': {
      check: checks.duplicateEdge,
      text: ({ rows }) => `Multiple records share the same source, kind and target.
${each(duplicateBatches(rows.map(row => row.facts)), duplicateText)}`,
    },
  },
  info: {
    'too-many-children': { text: ({ nodeIds }) => `Review the number of branches under ${nodeIds}. Keep natural collections together.` },
    'bad-structure': { text: ({ nodeIds }) => `Possible structural imbalance under ${nodeIds}. Siblings may legitimately have different roles.` },
    'fragmented-kinds': { text: ({ rows }) => `Review the kind vocabulary. Keep distinct meanings.
${each(rows, kindText)}` },
    'similar-colors': {
      check: checks.similarColors,
      text: ({ rows }) => `Some node kinds have similar colors.
${each(rows, paletteText)}
  - Make one color lighter or darker.`,
    },
    'missing-leaf-descriptions': {
      check: checks.missingLeafDescriptions,
      text: ({ rows }) => `More than half the leaves have no description.
  - Leaf node IDs: ${list(rows.flatMap(row => row.facts.leaves))}
  - Add a sentence explaining each leaf.`,
    },
  },
} satisfies LintTemplates;

function schemaText({ node, facts, where, scope }: Evidence<'schema'>) {
  const id = literal(node!);
  if ('retired' in facts) return `  - Remove \`layer\` from ${id}. Nest the node under its container.`;
  const source = location(where, scope);
  return `  - On ${id}${source}, move ${list(facts.fields)} from \`data\` to the top level.`;
}

function placementText({ node, facts }: Evidence<'parent-error'>) {
  if ('parent' in facts) return `  - Add missing parent ${literal(facts.parent)} or move ${literal(node!)} to the top level.`;
  if ('cycle' in facts) return `  - Break this cycle by removing one child placement: ${facts.cycle.map(literal).join(' → ')}.`;
  return '  - Use `children` for containment or rename the reserved edge kind `contains`.';
}

function definitionText({ node, facts, where, scope }: Evidence<'duplicate-id'>) {
  const files = list(facts.origins);
  const source = files ? ' in ' + files : location(where, scope);
  return `  - Node ID ${literal(node!)}${source}`;
}

function endpointText({ facts, where, scope }: Evidence<'dangling-edge'>) {
  const edge = edgeText(facts.source, facts.target, facts.kind);
  return `  - ${edge}${location(where, scope)}. Missing: ${list(facts.missing)}.`;
}

function kindText({ facts }: Evidence<'fragmented-kinds'>) {
  const heading = facts.space === 'node' ? 'Node' : 'Edge';
  return `  - ${heading} kinds (${facts.kinds.length}): ${list(facts.kinds)}`;
}

function paletteText({ facts }: Evidence<'uncolored-kind' | 'similar-colors'>) {
  const { file, field } = facts.target ?? { file: '_profile.json', field: 'nodePalette' };
  return `  - In ${literal(file)}, edit ${literal(field)} for ${list(facts.kinds)}.`;
}

function duplicateText(batch: ReturnType<typeof duplicateBatches>[number]) {
  const edges = batch.size === 1 ? 'edge' : 'edges';
  const copies = batch.redundant === 1 ? 'copy' : 'copies';
  const files = batch.files.length ? ' in ' + list(batch.files) : '';
  const advice = batch.differing ? 'Compare differing attributes before merging.' : `Remove ${batch.redundant} identical ${copies}.`;
  const sources = each(batch.sources, duplicateSourceText);
  return `  - ${batch.size} ${edges}, ${batch.count} copies each${files}. ${advice}
${sources}`;
}

type EdgeBatch = ReturnType<typeof duplicateBatches>[number];
function duplicateSourceText(source: EdgeBatch['sources'][number]) {
  const targets = source.kinds.map(group => {
    const kind = group[0].kind;
    const name = kind === undefined ? '(no kind)' : literal(kind);
    return `${name} → ${list(group.map(edge => edge.target))}`;
  }).join(' | ');
  const differences = each(source.differences, ({ edge, field, copies }) => {
    const values = copies.map(copy => {
      const value = copy.value === undefined ? '(absent)' : literal(copy.value);
      return copy.file ? value + ' in ' + literal(copy.file) : value;
    }).join(' / ');
    return `      - ${edgeText(edge.source, edge.target, edge.kind)}, field ${literal(field)}: ${values}.`;
  });
  return `    - From node ID ${literal(source.id)}: ${targets}
${differences}`.trimEnd();
}

function edgeText(from: string, to: string, kind?: string) {
  const relation = kind === undefined ? '' : ' · ' + literal(kind);
  return `${literal(from)} → ${literal(to)}${relation}`;
}

function location(where?: string, scope?: ReportFinding['scope']) {
  if (!where || scope === 'graph') return '';
  return (scope === 'version' ? ' in version ' : ' in ') + literal(where);
}

function sourceText(row: ReportFinding) {
  const place = location(row.where, row.scope);
  const [action, ...example] = row.fix?.split('\n') ?? [];
  const hint = action ? '\n    - ' + plain(action) : '';
  const sample = example.length ? '\n' + codeBlock(example.join('\n'), '      ') : '';
  return `  - ${plain(row.message)}${place}${hint}${sample}`;
}

// The fix preview appends its planned edits to each existing lint group.
export function diagnosticsText(found: ReportFinding[], preview?: (level: Level, code: string) => string) {
  return each(sections(graphLintText, found), section => {
    const groups = each(section.groups, group => {
      const description = group.text ? ' — ' + group.text : '';
      const sources = each(group.sources, sourceText);
      const edits = preview?.(section.level, group.code) ?? '';
      return `- **${plain(group.code)}** (${group.count})${description}${nextLine(sources)}${nextLine(edits)}`;
    });
    return `## ${section.heading} (${section.count})${nextLine(groups)}`;
  });
}
