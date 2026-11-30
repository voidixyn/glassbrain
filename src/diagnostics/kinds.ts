/** Vocabulary fragmentation, measured independently for nodes and semantic edges.
 * Hill diversity at q=1/2 gives sparse categories more weight than Shannon diversity.
 * Logarithmic growth avoids allowing thousands of categories in a large graph.
 * This is a readability heuristic, not a test of semantic correctness.
 */
export function kindDistribution(items: readonly { kind?: string }[]) {
  const counts = new Map<string, number>();
  for (const item of items) if (item.kind) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const sizes = [...counts].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const typed = sizes.reduce((sum, row) => sum + row.count, 0);
  const effective = sizes.reduce((sum, row) => sum + Math.sqrt(row.count / typed), 0) ** 2;
  const fragmentation = typed > 1 ? effective / Math.log(typed) : 0;
  const level: 'warn' | 'info' | undefined = typed >= 10 && fragmentation > 2 ? (fragmentation > 3 ? 'warn' : 'info') : undefined;
  return { level, total: items.length, typed, missing: items.length - typed, count: sizes.length, sizes, effective, fragmentation,
    reason: level ? 'too fragmented' : null };
}

export type KindDistribution = ReturnType<typeof kindDistribution>;

export function kindHeading(space: 'node' | 'edge', d: KindDistribution): string {
  return `${space} kinds: ${d.count}${d.reason ? ` (${d.reason})` : ''}`;
}

export function kindSummary(space: 'node' | 'edge', d: KindDistribution, labels: Record<string, string> = {}): string {
  return [kindHeading(space, d), ...d.sizes.map(row => `${Object.hasOwn(labels, row.kind) ? labels[row.kind] : row.kind} ${row.count}/${d.total}`),
    ...(d.missing ? [`(no kind) ${d.missing}/${d.total}`] : [])].join(' | ');
}
