export interface PaletteTarget {
  file: string;
  field: 'nodePalette' | 'profile.nodePalette';
}

export interface FactsByCode {
  'multiple-roots': { roots: string[] };
  'duplicate-edge': { source: string; target: string; kind?: string; count: number; files: string[]; differing: boolean; differences?: { field: string; copies: { file?: string; value?: string }[] }[] };
  'dangling-edge': { source: string; target: string; kind?: string; missing: string[] };
  'too-many-children': { count: number; layers: boolean; pressure?: number };
  'bad-structure': { score?: number; branchScore?: number; closest?: { a: string; b: string } };
  'uncolored-kind': { kinds: string[]; target?: PaletteTarget };
  'fragmented-kinds': { space: 'node' | 'edge'; kinds: string[]; fragmentation?: number };
  'missing-leaf-descriptions': { leaves: string[] };
  'similar-colors': { kinds: string[]; target?: PaletteTarget };
  'schema': { fields: string[] } | { retired: 'layer' };
  'parent-error': { parent: string } | { cycle: string[] } | { reserved: 'contains' };
  'duplicate-id': { origins: string[] };
}

type FindingDetail = { [K in keyof FactsByCode]: { code: K; facts: FactsByCode[K] } }[keyof FactsByCode];
export type ReportFinding = (FindingDetail | { code: string; facts?: undefined }) & {
  level: Level;
  where?: string;
  /** Graph-wide findings use a snapshot name in where. All other locations identify files. */
  scope?: 'graph' | 'version';
  node?: string;
  message: string;
  fix?: string;
};

export function groupBy<T>(items: T[], keyOf: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export const levels = ['error', 'warn', 'info'] as const;
export type Level = typeof levels[number];
type Codes = {
  error: 'schema' | 'multiple-roots' | 'parent-error' | 'field-conflict' | 'children-conflict' | 'duplicate-id' | 'dangling-edge';
  warn: 'schema' | 'bad-structure' | 'too-many-children' | 'uncolored-kind' | 'fragmented-kinds' | 'duplicate-edge';
  info: 'too-many-children' | 'bad-structure' | 'fragmented-kinds' | 'missing-leaf-descriptions' | 'similar-colors';
};
export type FindingCode = Codes[Level];
export type Finding = ReportFinding & { code: FindingCode; where: string };

export type Evidence<K extends FindingCode> = Extract<ReportFinding, { code: K; facts: unknown }>;
export type LintRule<K extends FindingCode> = {
  check?: import('./checks').Check<K>;
  text: string | ((data: { rows: Evidence<K>[]; nodeIds: string }) => string);
};
export type LintTemplates = { [L in Level]: { [K in Codes[L]]: LintRule<K> } };
export type FixTemplates = { [L in Level]: { [K in Codes[L]]: L extends 'info' ? null : K extends Repair['code']
  ? { apply: (...args: never[]) => unknown; text: (action: RepairFor<K>) => string } : null } };

export type Conflict = { id: string; field: string; evidence: string };
type Group = { parent: string; id: string; members: string[] };
type SchemaChange =
  | { op: 'set'; file: string; path: string; key: string; value: unknown; saved?: string }
  | { op: 'keep'; file: string; path: string; key: string; field: string }
  | { op: 'remove'; id: string; key: string }
  | { op: 'move'; id: string; fields: string[] };

export type Repair =
  | { code: 'multiple-roots'; id: string; roots: string[] }
  | ({ code: 'schema'; level: 'error' | 'warn' } & SchemaChange)
  | ({ code: 'parent-error' | 'field-conflict' | 'children-conflict' } & Conflict)
  | { code: 'parent-error'; from: string; to: string; key: string }
  | ({ code: 'bad-structure' } & Group)
  | ({ code: 'too-many-children' } & Group)
  | { code: 'dangling-edge'; id: string }
  | { code: 'uncolored-kind'; kind: string; color: string }
  | { code: 'duplicate-edge'; from: string; to: string; kind?: string; count: number; field?: string };

export type RepairFor<K extends Repair['code'], A = Repair> = A extends { code: infer C } ? K extends C ? A : never : never;

export interface FixResult {
  before: ReportFinding[];
  actions: Repair[];
  remaining: ReportFinding[];
  changed: boolean;
}
