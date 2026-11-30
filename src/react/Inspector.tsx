'use client';
import { useState, type ReactNode } from 'react';
import type { GraphModel, GraphEdge, GraphNode } from '../model';
import { edgeContentChanged, edgeKey } from '../diff';
import { NodeDot, ObjectRef } from './ObjectRef';
import { SheetHeader } from './Drawer';
import { EdgeMark } from './EdgeMark';
import { I, Icon } from './icons';
import { ZoomBoundary } from './ZoomBoundary';
import { ScrollArea } from './ScrollArea';
import { useStrings } from './i18n';

export function childrenOf(model: GraphModel, parent?: string | null) {
  return model.nodes.filter(n => n.parent === (parent ?? undefined))
    .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
}

export type ColorOf = (id: string, past?: boolean) => string | undefined;
export type InspectTarget = ({ node: string } | { edge: Pick<GraphEdge, 'source' | 'target' | 'kind'> }) & { past?: boolean };

function IdentityField({ mark, label, children }: { mark: ReactNode; label?: string; children: ReactNode }) {
  return <div className="gb-identity-field" title={label} aria-label={label}>
    <span className="gb-identity-mark" aria-hidden="true">{mark}</span>
    <div>{children}</div>
  </div>;
}

export function HeaderAction({ icon, label, hint = label, iconOnly, disabled, onClick }: { icon: string; label: string; hint?: string; iconOnly?: boolean; disabled?: boolean; onClick: () => void }) {
  return <button type="button" className={'gb-ibtn gb-header-action' + (iconOnly ? ' gb-icon-only' : '')} title={hint} aria-label={hint} disabled={disabled} onClick={onClick}>
    <Icon d={icon}/>{!iconOnly && <span>{label}</span>}
  </button>;
}

/** The Edit button unmounts when the form opens. Keep keyboard navigation in the
 * inspector while respecting any field that already took focus. */
function focusEditor(form: HTMLFormElement | null) {
  if (form && form.ownerDocument.activeElement === form.ownerDocument.body) {
    form.focus({ preventScroll: true });
  }
}

export function Inspector({ title, kind, mark, status, objectId, onClose, onBack, onEdit, scopeAction, onSubmit, foot, error, children }: {
  title: ReactNode; kind?: ReactNode; mark?: ReactNode; status?: ReactNode; objectId?: ReactNode; onClose: () => void; onBack?: () => void; onEdit?: () => void;
  scopeAction?: ReactNode; onSubmit?: () => void; foot?: ReactNode; error?: string | null; children: ReactNode;
}) {
  const t = useStrings();
  const body = <>
    <SheetHeader onDismiss={onClose}>
      <div className="gb-dh-controls">
        <HeaderAction iconOnly icon={I.back} label={onBack ? t.back : t.close}
          onClick={onBack ?? onClose}/>
      </div>
      <div className="gb-dh-title">
        {kind && <div className="gb-dh-meta">
          <IdentityField mark={mark}>{kind}</IdentityField>
          {objectId != null && <IdentityField mark={<Icon d={I.id} size={15}/>} label={t.id}>{objectId}</IdentityField>}
          {status}
        </div>}
        <div className="gb-dt">{title}</div>
      </div>
      {(scopeAction || onEdit) && <div className="gb-dh-controls">
        {scopeAction}
        {onEdit && <HeaderAction icon={I.edit} label={t.edit} onClick={onEdit}/>}
      </div>}
    </SheetHeader>
    <ScrollArea className={'gb-db' + (onSubmit ? ' gb-form' : '')}>{children}</ScrollArea>
    {error && <div className="gb-edit-err" role="alert">{error}</div>}
    {foot && <div className="gb-df">{foot}</div>}
  </>;
  return onSubmit ? <form className="gb-detail gb-edit" tabIndex={-1} ref={focusEditor} onSubmit={e => { e.preventDefault(); onSubmit(); }}
    onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose(); } }}>{body}</form> : <ZoomBoundary className="gb-detail">{body}</ZoomBoundary>;
}

export function NodeRef({ id, model, colorOf, sub, onPick }: {
  id: string; model?: GraphModel; colorOf: ColorOf; sub?: string; onPick?: (target: InspectTarget) => void;
}) {
  const name = model?.index.get(id)?.label ?? id;
  return <ObjectRef mark={<NodeDot color={colorOf(id)}/>} name={name} sub={sub} title={name}
    onPick={onPick && model?.index.has(id) ? () => onPick({ node: id }) : undefined}/>;
}

export function edgeName(edge: GraphEdge, labels: Record<string, string> | undefined, fallback: string) {
  return edge.label || (typeof edge.data?.name === 'string' && edge.data.name) || (edge.kind && (labels?.[edge.kind] ?? edge.kind)) || fallback;
}

export function DiffValue({ old, now, block }: { old?: ReactNode; now?: ReactNode; block?: boolean }) {
  const t = useStrings();
  return <div className={'gb-value-diff' + (block ? ' is-block' : '')}>
    {old != null && <del className="gb-was" aria-label={t.past}>{old}</del>}
    {now != null && <ins className="gb-now" aria-label={t.now}>{now}</ins>}
  </div>;
}

export function InspectorField({ label, htmlFor, children }: { label?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return <div className="gb-core-field">
    {label && (htmlFor ? <label className="gb-k" htmlFor={htmlFor}>{label}</label> : <span className="gb-k">{label}</span>)}
    {children}
  </div>;
}

export function pairItems<T>(before: T[], after: T[], key: (item: T) => string) {
  const previous = new Map(before.map(item => [key(item), item]));
  const pairs = after.map(now => {
    const k = key(now), old = previous.get(k);
    previous.delete(k);
    return { key: k, old, now: now as T | undefined };
  });
  for (const [key, old] of previous) pairs.push({ key, old, now: undefined });
  return pairs;
}

function RelationList<T>({ title, items, previous, keyOf, changed, render, columns, add }: {
  title: string; items: T[]; previous?: T[]; keyOf: (item: T) => string; changed: (old: T, now: T) => boolean;
  render: (old?: T, now?: T) => ReactNode; columns?: boolean; add?: () => void;
}) {
  const t = useStrings();
  const [expanded, setExpanded] = useState(false);
  let rows = pairItems(previous ?? [], items, keyOf);
  if (!rows.length && !add) return null;
  const limit = columns ? 4 : 2;
  if (previous) {
    const changes: typeof rows = [], rest: typeof rows = [];
    for (const r of rows) (!r.old || !r.now || changed(r.old, r.now) ? changes : rest).push(r);
    rows = changes.concat(rest);
  }
  return <section className="gb-rel-section" aria-label={title}>
    <div className="gb-list-head"><span className="gb-k">{title}</span>
      {previous && previous.length !== items.length ? <DiffValue old={previous.length} now={items.length}/> : <span>{items.length}</span>}
      {add && <button type="button" className="gb-ibtn gb-list-add" aria-label={title + ' +'} onClick={add}><Icon d={I.plus} size={14}/></button>}
    </div>
    {!!rows.length && <ul className={'gb-rel' + (columns ? ' gb-children' : '')}>{(expanded ? rows : rows.slice(0, limit)).map(r =>
      <li key={r.key}>{render(r.old, r.now)}</li>)}</ul>}
    {rows.length > limit && <button type="button" className="gb-link gb-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? t.showLess : t.moreItems(rows.length - limit)}</button>}
  </section>;
}

export type RelationSide = {
  model: GraphModel; children: GraphNode[]; edges: GraphEdge[]; colorOf: ColorOf; onPick?: (target: InspectTarget) => void;
};

export function NodeRelations({ id, current, previous, kindLabels, movedChild, ignore = new Set(), onAdd, onEditEdge }: {
  id: string; current: RelationSide; previous?: RelationSide; kindLabels?: Record<string, string>;
  movedChild?: (id: string) => boolean; ignore?: Set<string>;
  onAdd?: (group: 'child' | 'in' | 'out') => void; onEditEdge?: (edge: GraphEdge) => void;
}) {
  const t = useStrings();
  const ref = (side: RelationSide, id: string) => <NodeRef id={id} {...side}/>;
  const name = (e: GraphEdge) => edgeName(e, kindLabels, t.edge);
  function cell<T>(old: T | undefined, now: T | undefined, differs: boolean, body: (side: RelationSide, item: T) => ReactNode) {
    if (previous && (!old || !now || differs)) return <DiffValue old={old && body(previous, old)} now={now && body(current, now)}/>;
    return body(current, now!);
  }
  return <>
    <RelationList title={t.legendContainsName} columns items={current.children} previous={previous?.children} keyOf={n => n.id}
      changed={(a,b) => a.label !== b.label || !!movedChild?.(b.id)} add={onAdd && (() => onAdd('child'))}
      render={(old, now) => <>{cell(old, now, old?.label !== now?.label, (side,n) => ref(side,n.id))}
        {old && now && movedChild?.(now.id) && <DiffValue old={old.order} now={now.order}/>}</>}/>
    {(['in', 'out'] as const).map(direction => {
      const incoming = direction === 'in';
      const relation = ({ onPick }: RelationSide, edge: GraphEdge) => {
        const kind = edge.kind && (kindLabels?.[edge.kind] ?? edge.kind);
        const label = name(edge);
        return <ObjectRef mark={<EdgeMark kind={edge.kind} reverse={incoming}/>}
          name={<>{kind || label}{kind && label !== kind && <span className="gb-rel-note"> ({label})</span>}</>}
          onPick={onPick && (() => onPick({ edge }))}/>;
      };
      const end = (e: GraphEdge) => incoming ? e.source : e.target;
      const belongs = (e: GraphEdge) => (incoming ? e.target : e.source) === id;
      const peer = (side: RelationSide, e: GraphEdge) => side.model.index.get(end(e))?.label ?? end(e);
      return <RelationList key={direction} title={incoming ? t.inEdges : t.outEdges}
        items={current.edges.filter(belongs)} previous={previous?.edges.filter(belongs)} keyOf={edgeKey}
        changed={(a,b) => edgeContentChanged(a, b, ignore) || peer(previous!,a) !== peer(current,b)} add={onAdd && (() => onAdd(direction))}
        render={(old, now) => {
          if (onEditEdge && now) return <button type="button" className="gb-input gb-edge-row" onClick={() => onEditEdge(now)}>
            {relation(current, now)}{ref(current, end(now))}
          </button>;
          return <>
            <div>{cell(old, now, !!(old && now && name(old) !== name(now)), relation)}
              {old && now && name(old) === name(now) && edgeContentChanged(old, now, ignore) && <small className="gb-change">{t.change.changed}</small>}</div>
            <div className="gb-peer">{cell(old, now, !!(old && now && peer(previous!,old) !== peer(current,now)), (side,e) => ref(side,end(e)))}</div>
          </>;
        }}/>;
    })}
  </>;
}
