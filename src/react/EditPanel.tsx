'use client';
/* glassbrain · edit panel: takes the detail panel's place; you edit an object where you look at it.
 *
 * It is the same **inspector** as the detail panel (the right column outside the canvas, about "this object"), so the shell is the same:
 * header, scrolling body, footer pinned at the bottom. Fields look like the canvas overlays: inputs look like the search box,
 * the node picker dropdown like the search dropdown, nodes carry their color on the graph.
 *
 * Three kinds of fields, three treatments (see edit.ts):
 *   UI constrained  id (filled on creation, checked for duplicates on the spot), what it hangs under, an edge's ends: inputs / search pickers, valid by construction
 *   free content    label / kind / data: one JSON box; the host can swap in its own editor with `renderEditor`
 *   not editable    layer, source, derived flags: not shown
 *
 * The panel only produces ops and hands them to `onSubmit`, which returns null (done) or a reason. It never touches the model.
 */
import { NodeDot } from './ObjectRef';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { checkEdit, edgesOf, sameEdge, type EdgeRef, type EditError, type EditOp, type NodeFields } from '../edit';
import { edgeKey } from '../diff';
import { indexModel, type GraphModel } from '../model';
import { searchNodes } from '../view';
import { useStrings } from './i18n';
import { I, Icon } from './icons';
import { childrenOf, Inspector, InspectorField, NodeRef, NodeRelations, type ColorOf } from './Inspector';

/** Slot for the free content editor. Defaults to a monospaced textarea. */
export type RenderEditor = (p: { value: string; onChange: (v: string) => void }) => ReactNode;
export type EditTarget =
  | { what: 'node'; id?: string; parent?: string | null }
  | { what: 'edge'; source?: string; target?: string; edge?: EdgeRef };

const PICK_MAX = 8;

/** Pick a node by searching. The value is an id; empty = none picked (for "hangs under", that means top level). */
function NodePicker({ model, value, onChange, exclude, empty, autoFocus, label, colorOf, id: inputId }: {
  model: GraphModel; value: string | null; onChange: (id: string | null) => void;
  exclude?: (id: string) => boolean; empty?: string; autoFocus?: boolean; label: string; colorOf: ColorOf; id?: string;
}) {
  const t = useStrings();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const idx = useMemo(() => indexModel(model), [model]);
  const hits = useMemo(
    () => (q.trim() ? searchNodes(model, q).filter((id) => !exclude?.(id)).slice(0, PICK_MAX) : []),
    [model, q, exclude],
  );
  useEffect(() => setActive(0), [q]);
  /** After picking, focus stays on this field (the input becomes a button for the selection), and Tab moves on. */
  const curRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const choose = (id: string | null) => { onChange(id); setQ(''); setOpen(false); refocus.current = !!id; };
  const cur = value ? model.index.get(value) : null;
  useEffect(() => { if (refocus.current && curRef.current) { refocus.current = false; curRef.current.focus(); } });
  const pathOf = (id: string) => idx.ancestorsOf(id).slice(0, 2).reverse().map((a) => model.index.get(a)?.label).filter(Boolean).join(' / ');
  return (
    <div className="gb-pick">
      {cur && !open ? (
        <span className="gb-input gb-pick-selected"><button ref={curRef} type="button" id={inputId} className="gb-pick-cur" aria-label={`${label}: ${cur.label}`}
          onClick={() => setOpen(true)}
          onKeyDown={(e) => { if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); choose(null); setOpen(true); } }}>
          <NodeRef id={cur.id} model={model} colorOf={colorOf} sub={cur.id === cur.label ? undefined : cur.id} />
        </button>
          <button type="button" className="gb-ibtn gb-pick-x" aria-label={t.clearField + ' ' + label}
            onClick={() => { choose(null); setOpen(true); }}><Icon d={I.clear} size={15}/></button>
        </span>
      ) : (
        <span className="gb-input gb-pick-field">
          <Icon d={I.search} size={14} />
          <input
            id={inputId} aria-label={label} value={q} spellCheck={false}
            placeholder={value === null && empty ? empty : t.pick}
            autoFocus={autoFocus || open}
            onChange={(e) => { setQ(e.target.value); setOpen(true); }}
            onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
              else if (e.key === 'Enter') { e.preventDefault(); if (hits[active]) choose(hits[active]); }
              else if (e.key === 'Escape') { e.stopPropagation(); setQ(''); setOpen(false); }
            }}
          />
        </span>
      )}
      {open && hits.length > 0 && (
        <ul className="gb-pick-list gb-glass gb-raised gb-round" role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {hits.map((id, i) => (
            <li key={id} role="option" aria-selected={i === active} className={i === active ? 'on' : ''}
              onMouseEnter={() => setActive(i)} onClick={() => choose(id)}>
              <NodeRef id={id} model={model} colorOf={colorOf} sub={pathOf(id) || id} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const pretty = (v: unknown) => JSON.stringify(v, null, 2);

/** The JSON box holds `{ label, kind, data }`; other top-level keys merge into data, so a hand-written flat object works too. */
function readContent(text: string): NodeFields | null {
  let raw: unknown;
  try { raw = JSON.parse(text || '{}'); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { label, kind, data, ...rest } = raw as Record<string, unknown>;
  const out: NodeFields = {};
  if (typeof label === 'string' && label.trim()) out.label = label;
  if (typeof kind === 'string') out.kind = kind || undefined;
  const d = { ...(data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}), ...rest };
  if (Object.keys(d).length) out.data = d;
  return out;
}

export default function EditPanel({ target, model, onSubmit, onCancel, kindLabels, renderEditor, colorOf = () => undefined }: {
  target: EditTarget;
  model: GraphModel;
  /** Hand over one op. Returns null = done; otherwise the reason it could not be applied. */
  onSubmit: (op: EditOp) => EditError | null;
  onCancel: () => void;
  kindLabels?: Record<string, string>;
  renderEditor?: RenderEditor;
  /** A node's color on the graph (the dot in dropdowns, the selection and edge lists). */
  colorOf?: ColorOf;
}) {
  return target.what === 'node'
    ? <NodeForm key={target.id ?? '+'} target={target} model={model} onSubmit={onSubmit}
        onCancel={onCancel} kindLabels={kindLabels} renderEditor={renderEditor} colorOf={colorOf} />
    : <EdgeForm key={target.edge ? edgeKey(target.edge) : '+'} targetSpec={target} model={model} onSubmit={onSubmit} onCancel={onCancel} colorOf={colorOf} />;
}

/** Submit one op, and show the reason if it fails. */
function useSubmit(onSubmit: (op: EditOp) => EditError | null) {
  const t = useStrings();
  const [error, setError] = useState<string | null>(null);
  const submit = (op: EditOp) => {
    const e = onSubmit(op);
    setError(e ? t.error[e] : null);
    return !e;
  };
  return { error, setError, submit };
}

function SaveActions({ onCancel, label, disabled }: { onCancel: () => void; label: string; disabled?: boolean }) {
  const t = useStrings();
  return <span className="gb-form-act">
    <button type="button" className="gb-btn" onClick={onCancel}>{t.cancel}</button>
    <button type="submit" className="gb-btn gb-primary" disabled={disabled}>{label}</button>
  </span>;
}

function NodeForm({ target, model, onSubmit, onCancel, kindLabels, renderEditor, colorOf }: {
  target: { id?: string; parent?: string | null }; model: GraphModel;
  onSubmit: (op: EditOp) => EditError | null;
  onCancel: () => void; kindLabels?: Record<string, string>; renderEditor?: RenderEditor; colorOf: ColorOf;
}) {
  const t = useStrings();
  const uid = useId();
  const { error, setError, submit } = useSubmit(onSubmit);
  const node = target.id ? model.index.get(target.id) : undefined;
  const creating = !node;
  const [id, setId] = useState('');
  const [parent, setParent] = useState<string | null>(node ? node.parent ?? null : target.parent ?? null);
  const initial = useMemo(
    () => pretty(node ? { label: node.label, kind: node.kind ?? '', data: node.data ?? {} } : { label: '', kind: '', data: {} }),
    [node],
  );
  const [text, setText] = useState(initial);
  const initialBefore = useMemo(() => {
    const siblings = childrenOf(model, node?.parent ?? target.parent);
    return node ? siblings[siblings.findIndex(n => n.id === node.id) + 1]?.id ?? null : null;
  }, [model, node, target.parent]);
  const [before, setBefore] = useState<string | null>(initialBefore);
  const [nested, setNested] = useState<EditTarget | null>(null);
  const [confirming, setConfirming] = useState(false);
  const idErr = creating && id ? checkEdit(model, { op: 'addNode', id, set: {} }) : null;
  /** Cannot hang under itself or anything below itself. */
  const below = useMemo(() => {
    if (!node) return null;
    return indexModel(model).subtreeOf(node.id);
  }, [model, node]);
  const edges = node ? edgesOf(model, node.id) : [];
  const children = node ? childrenOf(model, node.id) : [];

  const save = () => {
    const content = readContent(text);
    if (!content) { setError(t.badJson); return; }
    if (creating) {
      if (submit({ op: 'addNode', id: id.trim(), set: { ...content, parent, before } })) onCancel();
      return;
    }
    // Submit only what changed: one op is one edit, so the patch reads well.
    const set: NodeFields = {};
    if ((content.label ?? node.id) !== node.label) set.label = content.label ?? node.id;
    if ((content.kind ?? undefined) !== node.kind) set.kind = content.kind;
    if (pretty(content.data ?? {}) !== pretty(node.data ?? {})) set.data = content.data ?? {};
    if (parent !== (node.parent ?? null)) set.parent = parent;
    if (before !== initialBefore || parent !== (node.parent ?? null)) set.before = before;
    if (!Object.keys(set).length) { onCancel(); return; }
    if (submit({ op: 'updateNode', id: node.id, set })) onCancel();
  };

  const foot = confirming && node ? (
    <>
      <span className="gb-confirm">{t.confirmRemove(edges.length)}</span>
      <span className="gb-form-act">
        <button type="button" className="gb-btn" onClick={() => setConfirming(false)}>{t.cancel}</button>
        <button type="button" className="gb-btn gb-danger" onClick={() => { if (submit({ op: 'removeNode', id: node.id })) onCancel(); }}><Icon d={I.trash} size={15}/>{t.remove}</button>
      </span>
    </>
  ) : (
    <>
      {node ? (
        <button type="button" className="gb-btn gb-danger-text" disabled={children.length > 0}
          title={children.length > 0 ? t.error['has-children'] : undefined}
          onClick={() => setConfirming(true)}><Icon d={I.trash} size={15}/>{t.remove}</button>
      ) : <span />}
      <SaveActions onCancel={onCancel} label={creating ? t.create : t.save} disabled={creating && (!id.trim() || !!idErr)}/>
    </>
  );

  if (nested) return <EditPanel target={nested} {...{ model, onSubmit, renderEditor, colorOf, kindLabels }} onCancel={() => setNested(null)}/>;
  const siblings = childrenOf(model, parent).filter(n => n.id !== node?.id);
  const ordered = !parent || model.index.get(parent)?.data?.unordered !== true;
  return (
    <Inspector title={node?.label ?? t.newNode} objectId={node?.id}
      mark={node && <NodeDot color={colorOf(node.id)}/>}
      kind={node && (node.kind ? kindLabels?.[node.kind] ?? node.kind : t.node)}
      onClose={onCancel} onSubmit={save} foot={foot} error={error}>
      {creating && <InspectorField label={t.id} htmlFor={`${uid}-id`}>
        <input id={`${uid}-id`} className={`gb-input${idErr ? ' is-bad' : ''}`} value={id} autoFocus spellCheck={false}
          onChange={(e) => setId(e.target.value)} />
        <small className={idErr ? 'is-bad' : ''}>{idErr ? t.error[idErr] : t.idHint}</small>
      </InspectorField>}
      <div className="gb-field-pair">
        <InspectorField label={t.parent} htmlFor={`${uid}-parent`}>
          <NodePicker id={`${uid}-parent`} model={model} value={parent} onChange={id => { setParent(id); setBefore(null); }} empty={t.noParent} label={t.parent}
            exclude={below ? (x) => below.has(x) : undefined} colorOf={colorOf} />
        </InspectorField>
        {ordered && <InspectorField label={t.position} htmlFor={`${uid}-before`}>
          <select id={`${uid}-before`} className="gb-input" value={before ?? ''} onChange={e => setBefore(e.target.value || null)}>
            {siblings.map((n, i) => <option key={n.id} value={n.id}>{i + 1}</option>)}
            <option value="">{siblings.length + 1}</option>
          </select>
        </InspectorField>}
      </div>
      {node && <NodeRelations id={node.id} current={{ model, children, edges, colorOf }} kindLabels={kindLabels}
        onAdd={group => setNested(group === 'child' ? { what: 'node', parent: node.id }
          : { what: 'edge', ...(group === 'in' ? { target: node.id } : { source: node.id }) })}
        onEditEdge={edge => setNested({ what: 'edge', edge })}/>}
      <InspectorField htmlFor={`${uid}-json`} label={<>{t.content} <em>{t.contentHint}</em></>}>
        {renderEditor
          ? renderEditor({ value: text, onChange: setText })
          : <textarea id={`${uid}-json`} className="gb-input gb-json" value={text} spellCheck={false} rows={5}
              onChange={(e) => setText(e.target.value)} />}
      </InspectorField>
    </Inspector>
  );
}

function EdgeForm({ targetSpec, model, onSubmit, onCancel, colorOf }: {
  targetSpec: Extract<EditTarget, { what: 'edge' }>; model: GraphModel; onSubmit: (op: EditOp) => EditError | null; onCancel: () => void; colorOf: ColorOf;
}) {
  const t = useStrings();
  const uid = useId();
  const { error, submit } = useSubmit(onSubmit);
  const original = targetSpec.edge && { source: targetSpec.edge.source, target: targetSpec.edge.target, kind: targetSpec.edge.kind };
  const existing = original && model.edges.find(e => sameEdge(e, original));
  const [source, setSource] = useState<string | null>(original?.source ?? targetSpec.source ?? null);
  const [target, setTarget] = useState<string | null>(original?.target ?? targetSpec.target ?? null);
  const [kind, setKind] = useState(existing?.kind ?? '');
  const [label, setLabel] = useState(existing?.label ?? '');
  const kinds = useMemo(() => [...new Set(model.edges.map((e) => e.kind).filter(Boolean) as string[])].sort(), [model]);
  const save = () => {
    if (!source || !target) return;
    if (original) {
      const set: Extract<EditOp, { op: 'updateEdge' }>['set'] = {};
      if (source !== original.source) set.source = source;
      if (target !== original.target) set.target = target;
      if (kind !== (existing?.kind ?? '')) set.kind = kind.trim();
      if (label !== (existing?.label ?? '')) set.label = label.trim();
      if (existing && !Object.keys(set).length) { onCancel(); return; }
      if (submit({ op: 'updateEdge', edge: original, set })) onCancel();
    } else if (submit({ op: 'addEdge', edge: { source, target, ...(kind.trim() && { kind: kind.trim() }), ...(label.trim() && { label: label.trim() }) } })) {
      onCancel();
    }
  };
  const foot = <>
    {original && <button type="button" className="gb-btn gb-danger-text" onClick={() => {
      if (submit({ op: 'removeEdge', edge: original })) onCancel();
    }}><Icon d={I.trash} size={15}/>{t.remove}</button>}
    <SaveActions onCancel={onCancel} label={original ? t.save : t.create} disabled={!source || !target}/>
  </>;
  return (
    <Inspector title={original ? t.editEdge : t.newEdge} onClose={onCancel} onSubmit={save} foot={foot} error={error}>
      <div className="gb-field-pair">
        <InspectorField label={t.source} htmlFor={`${uid}-s`}>
          <NodePicker id={`${uid}-s`} model={model} value={source} onChange={setSource} autoFocus={!original && !targetSpec.source} label={t.source} colorOf={colorOf}
            exclude={target ? x => x === target : undefined}/>
        </InspectorField>
        <InspectorField label={t.target} htmlFor={`${uid}-t`}>
          <NodePicker id={`${uid}-t`} model={model} value={target} onChange={setTarget} autoFocus={!original && !!targetSpec.source} label={t.target} colorOf={colorOf}
            exclude={source ? x => x === source : undefined}/>
        </InspectorField>
      </div>
      <InspectorField label={t.kind} htmlFor={`${uid}-k`}>
        <input id={`${uid}-k`} className="gb-input" value={kind} list={`${uid}-kinds`} spellCheck={false} onChange={(e) => setKind(e.target.value)} />
        <datalist id={`${uid}-kinds`}>{kinds.map((k) => <option key={k} value={k} />)}</datalist>
      </InspectorField>
      <InspectorField label={t.edgeLabel} htmlFor={`${uid}-l`}>
        <input id={`${uid}-l`} className="gb-input" value={label} spellCheck={false} onChange={(e) => setLabel(e.target.value)} />
      </InspectorField>
    </Inspector>
  );
}
