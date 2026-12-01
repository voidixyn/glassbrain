/* The page `npx glassbrain` writes: a self-contained html with data inlined in `window.__GLASSBRAIN__`.
 *
 * A thin layer around GraphCanvas: a top bar (title, version stepping, export) and nothing else. Opening by double click
 * (file://) works too: no pool is passed, layout runs on the main thread.
 *
 * Auto-fix runs in memory. Export saves the graph on screen.
 */
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { changeCount, edgeKey } from '../src/diff';
import { parseSources, toPhysical, toBundle } from '../src/profile';
import { buildModel, type GraphModel } from '../src/model';
import { applyEdit, checkNativeEdit, type EditOp } from '../src/edit';
import type { GraphView } from '../src/view';
import { DARK_THEME, LIGHT_THEME } from '../src/style';
import { ZoomBoundary } from '../src/react/ZoomBoundary';
import { StepButton, pageControlsCSS } from '../viewer/controls';
import GraphCanvas from '../src/react/GraphCanvas';
import { ignoreOf, inspectGraph, inspectProfile, openingView, profileFromJson } from './model';
import type { Finding } from './checks';
import type { PaletteTarget } from '../src/diagnostics/findings';
import { lintText } from '../src/prompts/lint';
import { planFix, nextFixPass, type FixPlan } from './fix';
import { fixText } from '../src/prompts/fix';

export interface Payload {
  lint?: { firstFixPass?: string; input: string; findings: Finding[]; paletteTarget?: PaletteTarget };
  title: string;
  display?: { labelSpacing?: number; semanticOpacity?: number };
  profile: Record<string, unknown> | null;
  versions: { name: string; fixBase?: string; profile?: Record<string, unknown> | null; input?: string; sources: { origin: string; text: string }[] }[];
  layouts: Record<string, Record<string, { x: number; y: number }>> | null;
  /** On open: which version to show; `compare` = compare with the previous one. */
  start: { at: number; compare: boolean };
}

declare global { interface Window { __glassbrainHost?: {
  snapshot(name: string, model: GraphModel, profile: Payload['profile']): void;
  followTheme(update: (dark: boolean) => void): () => void;
}; __GLASSBRAIN__: Payload; __glassbrain?: { layoutMs?: number; source?: string; nodes: number; positions?: Record<string, { x: number; y: number }> } } }

const data = window.__GLASSBRAIN__;
const ignore = ignoreOf(data.profile);
const last = data.versions.length - 1;
/** Re-parsing recomputes native ordering and layers. The merged edit buffer is
 * not a source file: carry ownership, including shared declarations, across it. */
function withOrigins(parsed: GraphModel, owners: GraphModel) {
  const edges = new Map(owners.edges.map(e => [edgeKey(e), e.origin]));
  return buildModel(parsed.nodes.map(n => {
    const owner = owners.index.get(n.id);
    return owner ? { ...n, origin: owner.origin, origins: owner.origins } : n;
  }), parsed.edges.map(e => ({ ...e, origin: edges.get(edgeKey(e)) ?? e.origin })), parsed.errors);
}

const dark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;

/** Mounted with the lint panel so ordinary graph navigation never runs the repair planner. */
function AutoFixButton({ model, profile, version, findings, onPreview }: {
  model: GraphModel; profile: Payload['profile']; version: Payload['versions'][number];
  findings: Finding[]; onPreview: (plan: FixPlan) => void;
}) {
  const { plan, reason } = useMemo(() => {
    try {
      const plan = planFix(model, profile, version.name, findings, version.sources);
      return plan.changed && plan.graph ? { plan } : { reason: 'Manual review needed' };
    } catch (error) {
      return { reason: error instanceof Error ? error.message : String(error) };
    }
  }, [model, profile, version, findings]);
  return <>
    {reason && <small>{reason}</small>}
    <button type="button" className="gb-ibtn" disabled={!plan}
      onClick={() => plan && onPreview(plan)}>Auto-fix</button>
  </>;
}

function App() {
  type Version = Payload['versions'][number] & { edited?: GraphModel; fixedFrom?: Version; local?: boolean };
  const [versions, setVersions] = useState<Version[]>(data.versions);
  const n = versions.length;
  const [at, setAt] = useState(Math.min(data.start.at, n - 1));
  const [compare, setCompare] = useState(data.start.compare && n > 1);
  const version = versions[at];
  const sourceFiles = useMemo(() => [...new Set(versions.flatMap(v => v.sources.map(s => s.origin)))], [versions]);
  const [undo, setUndo] = useState<{at:number; version:Version} | null>(null);
  const [proposal, setProposal] = useState<FixPlan | null>(null);
  useEffect(() => { setProposal(null); }, [at]);
  const [isDark, setDark] = useState(dark);
  useEffect(() => {
    if (window.__glassbrainHost) return window.__glassbrainHost.followTheme(setDark);
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const on = () => setDark(mq.matches);
    mq?.addEventListener('change', on);
    return () => mq?.removeEventListener('change', on);
  }, []);
  useEffect(() => {
    if (n < 2) return;
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea')) return;
      if (e.key === 'ArrowLeft') setAt((i) => Math.max(0, i - 1));
      if (e.key === 'ArrowRight') setAt((i) => Math.min(n - 1, i + 1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [n]);

  const profileJson = version.profile === undefined ? data.profile : version.profile;
  const profile = useMemo(() => profileFromJson('viewer', profileJson), [profileJson]);
  const [view, setView] = useState<GraphView>(() => openingView(profileJson));
  const cur = useMemo(() => version.edited ?? parseSources(version.sources,profile), [version,profile]);
  useEffect(() => { window.__glassbrainHost?.snapshot(version.name, cur, profileJson); }, [version.name, cur, profileJson]);
  const initialLint = version === data.versions[last] ? data.lint : undefined;
  const findings = useMemo(() => {
    if (initialLint) return initialLint.findings;
    const paletteTarget = version.local ? { file:'_profile.json', field:'nodePalette' as const } : data.lint?.paletteTarget;
    return [...inspectProfile(profileJson,paletteTarget?.file), ...inspectGraph(cur,profile,version.sources,{where:version.name,paletteTarget})];
  }, [initialLint,version,cur,profile,profileJson]);
  const names = versions.map(v => v.name);
  const firstPass = initialLint?.firstFixPass;
  const pass = firstPass && !names.includes(firstPass) ? firstPass : nextFixPass(version.fixBase ?? version.name,names);
  const issues = useMemo(() => findings.map(f => ({ ...f, kind:f.code, nodeId:f.node })), [findings]);
  const report = proposal ? fixText(proposal,pass) : lintText(findings,initialLint ? data.versions.length : 1);

  function applyFix() {
    if (!proposal?.graph || !proposal.changed) return;
    const next = {name:pass, local:true, fixedFrom:version, profile:proposal.profile,
      sources:[{origin:'graph.json',text:JSON.stringify(proposal.graph)}]};
    setVersions([...versions.slice(0,at+1),next,...versions.slice(at+1)]);
    setAt(at+1);
    setCompare(false);
    setUndo(null);
    setProposal(null);
  }
  function replaceVersion(next: Version) {
    setVersions(versions.map((v,i) => i === at ? next : v));
    setProposal(null);
  }
  const editNow = (op: EditOp) => {
    const next = applyEdit(cur,op);
    const sources = [{origin:'graph.json',text:JSON.stringify(toPhysical(next))}];
    const edited = withOrigins(parseSources(sources,profile),next);
    setUndo({at, version});
    replaceVersion({...version, local:true, sources, edited});
  };
  const exportAll = () => {
    const bundle = version.fixedFrom ? { name:version.fixedFrom.name, ...toPhysical(cur), profile:profileJson } : toBundle(cur,profileJson);
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = version.fixedFrom ? version.name + '.json' : 'graph.bundle.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const diffing = compare && at > 0;
  const previous = version.fixedFrom ?? versions[at-1];
  const compareWith = useMemo(() => diffing ? {
    model: previous.edited ?? parseSources(previous.sources,profile),
    options: { labels: { before:previous.name, after:version.name }, ignore },
  } : undefined, [diffing,previous,profile,version]);
  const theme = isDark ? DARK_THEME : LIGHT_THEME;
  const name = version.name;

  useEffect(() => {
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    document.body.style.background = theme.canvas;
  }, [isDark, theme]);

  return (
    <ZoomBoundary className="viewer">
      <header className="viewer-header">
        <h1 title={data.title}><i className="page-dot" aria-hidden="true" /><span>{data.title}</span></h1>
        {n > 1 && <div className="viewer-versions" role="group" aria-label="Versions">
          <StepButton direction="previous" label="Previous version" disabled={at === 0} onClick={() => setAt(at - 1)} />
          <span className="viewer-version" title={name}>{at + 1}/{n} · {name}</span>
          <StepButton direction="next" label="Next version" disabled={at === n - 1} onClick={() => setAt(at + 1)} />
          <label className="page-toggle">
            <input type="checkbox" checked={diffing} disabled={at === 0} onChange={(e) => { setCompare(e.target.checked); setProposal(null); }} />
            <span>compare with {at > 0 ? previous.name : 'previous'}</span>
          </label>
        </div>}
        <div className="viewer-actions">
          {undo?.at === at && <button type="button"
            onClick={() => { replaceVersion(undo.version); setUndo(null); }}>Undo change</button>}
          <button type="button" className="viewer-export" onClick={exportAll}
            title="Download the complete current graph and profile">Export</button>
        </div>
      </header>
      <div style={{ flex: 1, minHeight: 0 }}>
        <GraphCanvas
          datasetKey={data.title}
          model={cur}
          issues={issues}
          issueReport={report}
          issueActions={diffing ? undefined : proposal ? <>
            <button type="button" className="gb-ibtn" onClick={applyFix}
              disabled={!proposal.graph || !proposal.changed}>Apply</button>
            <button type="button" className="gb-ibtn" onClick={() => setProposal(null)}>Cancel</button>
          </> : findings.some(f => f.level !== 'info') && <AutoFixButton model={cur} profile={profileJson}
            version={version} findings={findings} onPreview={setProposal} />}
          profile={profile}
          theme={theme}
          compareWith={compareWith}
          labelSpacing={data.display?.labelSpacing}
          semanticOpacity={data.display?.semanticOpacity}
          sourceFiles={sourceFiles}
          layout={data.layouts?.[name] ?? null}
          layoutMode="fresh"
          view={view}
          onEdit={editNow}
          validateEdit={op => checkNativeEdit(cur, op)}
          onViewChange={setView}
          onLayout={(pos, info) => { window.__glassbrain = { layoutMs: info.ms, source: info.source, nodes: Object.keys(pos).length, positions: pos }; }}
          note={(visible, delta) => delta
            ? <span><b>{delta.labels.before}</b> → <b>{delta.labels.after}</b> · {changeCount(delta)} changes</span>
            : version.local
              ? <span><b>{version.edited ? 'Edited' : name}</b> · Export to save</span>
              : <span><b>{n > 1 ? name : data.title}</b> · {visible.nodes.length} nodes</span>}
        />
      </div>
    </ZoomBoundary>
  );
}

const css = document.createElement('style');
css.textContent = `${pageControlsCSS}
* { box-sizing:border-box; }
html,body,#glassbrain { height:100%; margin:0; }
.viewer { display:flex; flex-direction:column; height:100%; font:13px/1.4 system-ui,sans-serif; color:var(--ink); }
.viewer-header { display:flex; align-items:center; gap:8px 16px; padding:9px 16px; border-bottom:1px solid var(--line); background:var(--rail); }
.viewer-header h1 { display:flex; align-items:center; gap:10px; min-width:0; margin:0; font-size:17px; line-height:1.3; font-weight:650; letter-spacing:-.035em; }
.viewer-header h1 span, .viewer-version, .viewer-versions label span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.viewer-versions,.viewer-actions { display:flex; align-items:center; gap:6px; min-width:0; }
.viewer-versions { flex:0 1 auto; }
.viewer-version { min-width:0; padding:0 4px; font-weight:550; font-variant-numeric:tabular-nums; color:var(--ink2); }
.viewer-header :where(button:not(.page-arrow),label) { height:30px; border:1px solid var(--line); border-radius:8px; background:var(--bg);
  color:var(--ink); font:550 12px/1 system-ui,sans-serif; cursor:pointer; }
.viewer-versions .page-arrow { flex:0 0 30px; height:30px; border:1px solid var(--line); background:var(--bg); }
.viewer-versions .page-toggle { display:flex; align-items:center; gap:5px; min-width:0; padding:0 9px; }
.viewer-versions input { margin:0; accent-color:var(--accent); }
.viewer-actions { flex:none; margin-left:auto; }
.viewer-actions button { padding:0 12px; }
.viewer-actions .viewer-export { color:var(--accent); background:var(--accent-soft); }
.viewer-header :is(button,label):hover:not(:disabled,:has(:disabled)) { border-color:var(--accent); }
.viewer-actions button:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
@media (max-width:600px) {
  .viewer-header { flex-wrap:wrap; padding:8px 12px; }
  .viewer-header h1 { flex:1; }
  .viewer-versions { order:1; flex:1 0 100%; }
}
`;
document.head.appendChild(css);
const host = document.getElementById('glassbrain') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'glassbrain' }));
createRoot(host).render(<App />);
