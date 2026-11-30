import type { TreeEntry, TreeResult } from '../diagnostics/tree';
import { each, nextLine } from '../diagnostics/markdown';

export function treeText({ header, entries, more }: TreeResult) {
  const outline = each(entries, entry => entry.text);
  const omitted = more ? `… ${more} more lines` : '';
  const truncated = more || entries.some(entry => entry.collapsed || entry.id === null);
  const hint = truncated ? 'Explore a branch with --path <id> and --depth <levels>.' : '';
  return `${header}${nextLine(outline)}${nextLine(omitted)}${nextLine(hint)}`;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const treeRows = {
  header: (title: string, s: { nodes: number; edges: number; roots: number; depth: number; layers: number }) => {
    const floors = s.layers ? ' · ' + count(s.layers, 'layer') : '';
    return `${title}  ${count(s.nodes, 'node')} · ${count(s.edges, 'edge')} · ${count(s.roots, 'root')} · depth ${s.depth}${floors}`;
  },
  path: (labels: string[]) => `\npath: ${labels.join(' › ')}`,
  label: (label: string, missing: boolean) => `${label}${missing ? ' (parent missing)' : ''}`,
  edge: (kind: string | undefined, label: string) => `${kind ?? '→'}::${label}`,
  orphan: (label: string, inside: number) => `${label}${inside ? '  ' + count(inside, 'node') : ''}`,
  more: (n: number, what = '') => `… ${n} more${what}`,
  node: (entry: Omit<TreeEntry, 'text'>, branch: string, showId: boolean, edgeLimit: number) => {
    const rank = entry.order === undefined ? '' : `[${entry.order}] `;
    const id = showId ? ` [${entry.id}]` : '';
    const below = entry.collapsed ? `  ${count(entry.nodes, 'node')} below · ${entry.deep} deep` : '';
    const edges = entry.edges.slice(0, edgeLimit).join(', ');
    const more = entry.edges.length > edgeLimit ? ` … ${entry.edges.length - edgeLimit} more` : '';
    const relations = edges ? `  (${edges}${more})` : '';
    return `${branch}${rank}${entry.label}${id}${below}${relations}`;
  },
};
