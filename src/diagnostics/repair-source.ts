// Recover identifiable records before normal parsing can discard their invalid fields.
// Only materialize placeholders for missing identities. An unreadable document or
// an unsupported container stays an explicit blocker in the shared report.
import type { Repair } from './findings';
import type { RawSource } from '../profile';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const identity = (v: unknown) => (typeof v === 'string' || typeof v === 'number') && !!String(v).trim();

export function remember(data: Row, field: string, value: unknown) {
  let key = field;
  for (let i = 2; Object.hasOwn(data, key); i++) key = field + i;
  data[key] = value;
  return key;
}

export function repairSources(sources: RawSource[], notes: Repair[]): RawSource[] | undefined {
  const documents: { origin: string; doc: Row }[] = [];
  const used = new Set<string>();
  for (const source of sources) {
    let doc: unknown;
    try { doc = JSON.parse(source.text); } catch { return; }
    if (!record(doc) || (!('nodes' in doc) && !('edges' in doc))) return;
    documents.push({ origin: source.origin, doc });
    // Reserve both declared and referenced ids, including misplaced declarations.
    const stack = [doc];
    while (stack.length) for (const value of Object.values(stack.pop()!)) {
      if (Array.isArray(value)) { for (const item of value) if (record(item)) stack.push(item); }
      else if (record(value)) stack.push(value);
      else if (identity(value)) used.add(String(value));
    }
  }
  let serial = 0;
  const allocate = (role: string) => {
    let id: string;
    do { id = 'unresolved-' + role + '-' + (++serial); } while (used.has(id));
    used.add(id);
    return id;
  };
  for (const { origin, doc } of documents) {
    const nodes = doc.nodes ?? [], edges = doc.edges ?? [];
    if (!Array.isArray(nodes) || !Array.isArray(edges) || !edges.every(record)) return;
    const stack = nodes.map((row, i) => ({ row, at: 'nodes[' + i + ']' })).reverse();
    const assign = (row: Row, key: string, value: unknown, at: string) => {
      const previous = Object.hasOwn(row, key) ? remember(row, 'sourceValue', { field: key, value: row[key] }) : undefined;
      row[key] = value;
      notes.push({ code: 'schema', level: 'error', op: 'set', file: origin, path: at, key, value, saved: previous });
    };
    while (stack.length) {
      const { row, at } = stack.pop()!;
      if (!record(row)) return;
      if (record(row.data)) {
        for (const key of ['id', 'label', 'kind', 'description', 'children']) if (Object.hasOwn(row.data, key)) {
          if (!Object.hasOwn(row, key)) row[key] = row.data[key];
          else if (JSON.stringify(row[key]) !== JSON.stringify(row.data[key])) {
            const field = remember(row, 'sourceValue', { field: 'data.' + key, value: row.data[key] });
            notes.push({ code: 'schema', level: 'error', op: 'keep', file: origin, path: at, key, field });
          }
          delete row.data[key];
          notes.push({ code: 'schema', level: 'error', op: 'move', id: String(row.id ?? at), fields: [key] });
        }
      }
      if (Object.hasOwn(row, 'layer')) {
        delete row.layer;
        notes.push({ code: 'schema', level: 'error', op: 'remove', id: String(row.id ?? at), key: 'layer' });
      }
      if (!identity(row.id)) assign(row, 'id', allocate('node'), at);
      for (const key of ['label', 'name', 'kind', 'description']) {
        if (Object.hasOwn(row, key) && typeof row[key] !== 'string') assign(row, key, JSON.stringify(row[key]), at);
      }
      if (row.children !== undefined) {
        if (!Array.isArray(row.children)) return;
        for (let i = row.children.length - 1; i >= 0; i--) stack.push({ row: row.children[i], at: at + '.children[' + i + ']' });
      }
    }
    for (const [i, e] of edges.entries()) {
      const at = 'edges[' + i + ']';
      for (const [key, alias] of [['source', 'from'], ['target', 'to']]) {
        if (!identity(e[key] ?? e[alias])) assign(e, key, allocate(key), at);
      }
      if (Object.hasOwn(e, 'weight')) {
        const value = Number(e.weight);
        if (Number.isFinite(value) && (value !== e.weight || value < 0 || value > 1))
          assign(e, 'weight', Math.min(1, Math.max(0, value)), at);
      }
    }
  }
  return documents.map(({ origin, doc }) => ({ origin, text: JSON.stringify(doc) }));
}
