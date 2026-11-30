'use client';
import { I } from './icons';
import { NodeDot } from './ObjectRef';
import type { ReactNode } from 'react';
import type { DetailSpec } from '../profile';
import { useStrings } from './i18n';
import { buildModel, type GraphModel, type GraphNode } from '../model';
import { edgeContent, edgeContentChanged, stable, type GraphDelta } from '../diff';
import { edgesOf, sameEdge } from '../edit';
import { childrenOf, edgeName, DiffValue, HeaderAction, Inspector, InspectorField, NodeRef, NodeRelations, pairItems, type ColorOf, type InspectTarget } from './Inspector';
import { EdgeMark } from './EdgeMark';
import { renderInline, renderMarkdown, type MarkdownOptions } from './markdown';

export interface SelectedNode {
  id: string;
  label: string;
  kind: string;
  layer?: string;
  parent?: string;
  order?: number;
  origin?: string | null;
  /** Has children. */
  container?: boolean;
  detail: Record<string, unknown> | null;
}

export interface DetailPanelProps {
  node: SelectedNode;
  spec: DetailSpec;
  kindLabels: Record<string, string>;
  onClose: () => void;
  /** Rich text renderer injection (the host's markdown component). Defaults to the library's small one (see markdown.tsx). */
  renderText?: (text: string) => ReactNode;
  /** For the default markdown: how relative URLs resolve, and where a `node:<id>` link goes when clicked. */
  markdown?: MarkdownOptions;
  /** Only when editable: the header gets "Edit", and the panel swaps to the edit form (see EditPanel). */
  onEdit?: () => void;
  /** Its color on the graph: the dot before the kind in the title, the same mark as on the graph and in the search dropdown. */
  color?: string;
}

export function inspect(model: GraphModel, target: InspectTarget | undefined, originalNode?: GraphNode) {
  if (!target) return undefined;
  const node = 'node' in target ? model.index.get(target.node) : undefined;
  const edge = 'edge' in target ? model.edges.find(e => sameEdge(e, target.edge)) : undefined;
  if (!node && !edge) return undefined;
  const children = node ? childrenOf(model, node.id) : [];
  return { model, node, originalNode: originalNode ?? node, edge, children, edges: node ? edgesOf(model, node.id) : [] };
}
type Subject = NonNullable<ReturnType<typeof inspect>>;
type Field = { key: string; label: string; raw: unknown; body: ReactNode; block?: boolean };

type InspectorProps = Pick<DetailPanelProps, 'spec' | 'kindLabels' | 'onClose' | 'onEdit' | 'renderText'> & {
  scope?: { subtree?: string | null; change: (id: string | null) => void }; membership?: string;
  before?: Subject; after?: Subject; delta?: GraphDelta | null; colorOf: ColorOf;
  onPick?: (target: InspectTarget) => void; onBack?: () => void;
  markdownFor?: (side: Subject) => MarkdownOptions;
};

export function ObjectDetails({ before, after, delta, spec, kindLabels, onClose, onEdit, scope, membership, onBack, renderText, markdownFor, onPick, colorOf }: InspectorProps) {
  const t = useStrings();
  const subject = after ?? before;
  if (!subject) return null;
  const { node, edge } = subject;
  const both = !!(before && after);
  const ignore = new Set(delta?.ignore);
  const change = node && delta?.byId.get(node.id);
  const links = (side: Subject) => ({
    model: side.model, colorOf: (id: string) => colorOf(id, side === before),
    onPick: onPick && ((item: InspectTarget) => onPick({ ...item, past: side === before })),
  });
  const link = (side: Subject, id: string) => <NodeRef id={id} {...links(side)}/>;
  const fields = (side?: Subject): Field[] => {
    if (!side) return [];
    const { node: n, edge: e, model } = side;
    const data = n?.data ?? (e ? edgeContent(e) : {});
    const rows = new Map<string, Field>();
    let content = false;
    const add = (key: string, label: string, raw: unknown, body?: ReactNode, block = false) => {
      if (raw === undefined) return;
      const fieldKey = content ? 'data:' + key : key;
      rows.set(fieldKey, { key: fieldKey, label, raw, body: body ?? (raw === '' ? '“”' : typeof raw === 'object' ? JSON.stringify(raw, null, 2) : String(raw)), block });
    };
    if (n) {
      add('@parent', t.parent, n.parent ?? null, n.parent ? link(side, n.parent) : t.noParent);
      const siblings = childrenOf(model, n.parent);
      const order = n.parent && model.index.get(n.parent)?.data?.unordered === true ? undefined : n.order;
      const pick = links(side).onPick;
      if (siblings.length > 1 && pick) {
        const at = siblings.findIndex(sibling => sibling.id === n.id);
        const arrow = (target: GraphNode | undefined, icon: string, label: string) =>
          <HeaderAction iconOnly icon={icon} label={label} hint={target ? label + ' · ' + target.label : label}
            disabled={!target} onClick={() => target && pick({ node: target.id })}/>;
        add('@position', t.position, order ?? null, <span className="gb-position">
          {arrow(siblings[at - 1], I.back, t.previousSibling ?? 'Previous sibling')}
          <span>{order}</span>
          {arrow(siblings[at + 1], I.forward, t.nextSibling ?? 'Next sibling')}
        </span>);
      } else if (siblings.length > 1) add('@position', t.position, order);
    }
    if (e) {
      add('@source', t.source, e.source, link(side, e.source));
      add('@target', t.target, e.target, link(side, e.target));
    }
    content = true;
    const md = markdownFor?.(side);
    const skip = new Set(['id', 'kind', 'label', ...(n ? ['parent', 'order', 'children', 'layer'] : []), ...(spec.skip ?? [])]);
    if (data.name === n?.label || data.name === e?.label || (e && !e.label)) skip.add('name');
    for (const { key, label } of spec.line ?? []) { add(key, label, data[key]); skip.add(key); }
    if (typeof data.description === 'string' && data.description) {
      add('description', '', data.description, renderText ? renderText(data.description) : renderMarkdown(data.description, md), true);
      skip.add('description');
    }
    for (const { key, label } of spec.list ?? []) {
      const list = data[key];
      if (Array.isArray(list) && list.length) add(key, label, list, <ul>{list.map((v,i) => {
        const text = spec.linkify?.(key, String(v)) ?? String(v);
        return <li key={i}>{renderText ? renderText(text) : renderInline(text, md)}</li>;
      })}</ul>, true);
      skip.add(key);
    }
    for (const [key, value] of Object.entries(data)) if (!skip.has(key)) add(key, key, value);
    return [...rows.values()];
  };
  const name = (s: Subject) => s.node?.label ?? edgeName(s.edge!, kindLabels, t.edge);
  const kind = (s: Subject) => {
    const k = s.node?.kind ?? s.edge?.kind;
    if (s.edge && (!k || name(s) === (kindLabels[k] ?? k))) return t.edge;
    return (k && (kindLabels[k] ?? k)) || (s.node ? t.node : t.edge);
  };
  const paired = pairItems(fields(before), fields(after), f => f.key);
  const movedChild = (id: string) => delta?.byId.get(id)?.fields?.includes('position') ?? false;
  const status = delta && (!before ? 'added' : !after ? change?.kind ?? 'removed' :
    change?.kind ?? (before.edge && after.edge && edgeContentChanged(before.edge, after.edge, ignore) ? 'changed' : undefined));
  const renderField = ({ key, old, now }: (typeof paired)[number]) => {
    const ignored = key.startsWith('data:') && ignore.has(key.slice(5));
    if (both && !now && ignored) return null;
    const field = (now ?? old)!;
    const compare = both && !ignored && (key !== '@position' || change?.fields?.includes('position') || change?.kind === 'moved');
    const changed = compare && (!old || !now || stable(old.raw, ignore) !== stable(now.raw, ignore));
    const body = changed ? <DiffValue old={old?.body} now={now?.body} block={field.block}/> : <div className="gb-value">{field.body}</div>;
    return <InspectorField key={key} label={field.label}>{body}</InspectorField>;
  };
  const id = (s?: Subject) => s?.originalNode?.id ?? s?.edge?.id;
  const objectId = both && !ignore.has('id') && id(before) !== id(after)
    ? <DiffValue old={id(before)} now={id(after)}/> : id(subject);
  const atRoot = !!node && node.id === scope?.subtree;
  const scopeAction = scope && node && (atRoot || !!before?.children.length || !!after?.children.length)
    ? <HeaderAction icon={atRoot ? I.exit : I.enter} label={atRoot ? t.exitScopeLabel : t.viewSubtree}
        hint={atRoot ? t.exitScope : t.viewSubtreeTip} onClick={() => scope.change(atRoot ? null : node.id)}/>
    : undefined;
  return <Inspector {...{ onClose, onEdit, scopeAction, onBack, objectId }}
    title={before && after && name(before) !== name(after) ? <DiffValue old={name(before)} now={name(after)}/> : name(subject)}
    mark={node ? <NodeDot color={colorOf(node.id, !after)}/> : <EdgeMark kind={edge?.kind}/>}
    kind={before && after && kind(before) !== kind(after) ? <DiffValue old={kind(before)} now={kind(after)}/> : kind(subject)}
    status={status && <span className="gb-change">{membership ?? t.change[status]}</span>}>
    <div className="gb-field-pair">{paired.filter(p => p.key.startsWith('@')).map(renderField)}</div>
    {change?.kind === 'merged' && change.pairId && <div className="gb-line"><span className="gb-k">{t.change.merged}</span>
      <button type="button" className="gb-link" onClick={() => onPick?.({ node: change.pairId! })}>{delta?.after.index.get(change.pairId)?.label}</button></div>}
    {node && <NodeRelations id={node.id} current={{ ...subject, ...links(subject) }}
      previous={both ? { ...before!, ...links(before!) } : undefined} {...{ kindLabels, movedChild, ignore }}/>}
    {paired.filter(p => !p.key.startsWith('@')).map(renderField)}
    {!paired.some(p => !p.key.startsWith('@')) && !subject.children.length && !subject.edges.length && !node?.parent && !edge && <div className="gb-dempty">{t.noDetails}</div>}
  </Inspector>;
}

/** Standalone API for hosts that only have a selected-node snapshot. */
export default function DetailPanel({ node, color, markdown, ...props }: DetailPanelProps) {
  const n: GraphNode = { ...node, origin: node.origin ?? undefined, data: node.detail ?? undefined };
  const model = buildModel([n], []);
  return <ObjectDetails {...props} after={inspect(model, { node: n.id })} colorOf={() => color} markdownFor={() => markdown ?? {}}/>;
}
