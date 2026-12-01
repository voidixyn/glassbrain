/* CLI and adapters — tests the bundled dist/cli/glassbrain.js and dist/adapters.js (like the other tests, it tests the build output).
 *
 * The fixtures for other formats are minimal shapes cut down from their source code and from real output committed in their public repos:
 *   Graphify            to_json in graphify/export.py (NetworkX node-link, links + relation)
 *   Understand-Anything KnowledgeGraph in packages/core/src/types.ts (nodes / edges / layers)
 *   MCP memory          the JSONL of servers/src/memory (type: entity / relation)
 * The real outputs themselves stay out of the repo (they are analyses of other people's code); they were only checked locally.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { adapt, convertGraphify, convertUnderstand } from '../dist/adapters.js';
import { defineProfile, deriveLayers, parseSources, buildModel, toPhysical } from '../dist/core.js';

const CLI = path.resolve('dist/cli/glassbrain.js');
const FX = path.resolve('test/fixtures');
// Generated scenarios use the runtime model API; files handed to the CLI are native children forests.
const nativeJSON = (doc: any) => {
  if (!Array.isArray(doc?.nodes) || !doc.nodes.some((n: any) => n && ('parent' in n || 'order' in n))) return JSON.stringify(doc);
  return JSON.stringify({ ...doc, ...toPhysical(buildModel(doc.nodes.map((n:any) => ({...n, id:String(n.id), label:String(n.label ?? n.name ?? n.id), parent:n.parent ?? undefined, data:n})), (doc.edges ?? []).map((e:any)=>({...e,data:e})))) });
};
const nodesById = (doc: any): Record<string, any> => Object.fromEntries(parseSources([{origin:'result',text:JSON.stringify(doc)}]).nodes.map(n=>[n.id,{...n.data,parent:n.parent,order:n.order}]));
const run = (...args: string[]) => spawnSync('node', [CLI, ...args], { encoding: 'utf8' });
const json = (...args: string[]) => JSON.parse(execFileSync('node', [CLI, ...args, '--json'], { encoding: 'utf8' }));

test('all native commands reject old alpha parent/order formats, including convert without writing output', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gb-retired-alpha-'));
  const file=path.join(dir,'old.json'), out=path.join(dir,'out');
  for (const child of [{id:'a',parent:'r',order:1},{id:'a',parent:'r@1'},{id:'a',parent:'r@-1'}]) {
    const text=JSON.stringify({nodes:[{id:'r',parent:null},child]});fs.writeFileSync(file,text);
    const converted=run('convert',file,out);
    assert.notEqual(converted.status,0);assert.equal(fs.existsSync(out),false);
    assert.equal(run('convert',file).stdout,'');
    for(const [cmd,args] of [['lint',['--json']],['view',['--no-open','--out',path.join(dir,'old.html')]],['tree',[]],['restructure',['--dry-run']],['diff',[file]]] as const) {
      assert.notEqual(run(cmd,file,...args).status,0,`${cmd} rejects retired fields`);
    }
    assert.equal(fs.readFileSync(file,'utf8'),text);
  }
  fs.rmSync(dir,{recursive:true,force:true});
});

test('native contains edges report parent-error and block HTML export', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-reserved-edge-'));
  fs.writeFileSync(path.join(dir, 'graph.json'), nativeJSON({
    nodes: [{ id: 'root', parent: null }, { id: 'child', parent: 'root', order: 1 }],
    edges: [{ source: 'root', target: 'child', kind: 'contains' }],
  }));
  fs.writeFileSync(path.join(dir, '_profile.json'), nativeJSON({ edgePalette: { contains: '#123456' } }));
  const lint = run('lint', dir, '--json');
  assert.equal(lint.status, 1);
  assert.ok(JSON.parse(lint.stdout).issues.some((f: any) => f.code === 'parent-error' && f.level === 'error' && /reserved/.test(f.message)));
  const html = path.join(dir, 'out.html');
  assert.equal(run('view', dir, '--out', html).status, 1);
  assert.equal(fs.existsSync(html), false);
});

test('command aliases preserve lint exit policies and restructure dry-run results', () => {
  for (const [fixture, flags] of [['broken.json', []], ['warn', []], ['warn', ['--strict']]] as const) {
    const canonical = run('lint', path.join(FX, fixture), '--json', ...flags);
    const alias = run('validate', path.join(FX, fixture), '--json', ...flags);
    assert.equal(alias.status, canonical.status);
    assert.equal(alias.stdout, canonical.stdout);
    assert.equal(alias.stderr, canonical.stderr);
  }
  const args = [path.join(FX, 'versions/2-second'), '--dry-run', '--json'];
  const canonical = run('restructure', ...args), alias = run('re-structure', ...args);
  assert.equal(canonical.status, 0, canonical.stderr);
  assert.equal(alias.status, canonical.status);
  assert.equal(alias.stdout, canonical.stdout);
});

test('Graphify: contains / method become containment, files go into folders, other relations become edges', () => {
  const g = convertGraphify({
    directed: true, multigraph: false,
    nodes: [
      { id: 'src_a_ts', label: 'a.ts', file_type: 'code', source_file: 'src/a.ts' },
      { id: 'a_cls', label: 'Cls', file_type: 'code', source_file: 'src/a.ts' },
      { id: 'a_cls_run', label: '.run()', file_type: 'code', source_file: 'src/a.ts' },
      { id: 'a_free', label: 'free()', file_type: 'code', source_file: 'src/a.ts' },
      { id: 'why', label: 'Why run exists', file_type: 'rationale', source_file: 'src/a.ts' },
      { id: 'idea', label: 'Idea', file_type: 'concept', source_file: 'README.md' },
      { id: 'floating', label: 'Floating', file_type: 'concept', source_file: '' },
    ],
    links: [
      { source: 'src_a_ts', target: 'a_cls', relation: 'contains', confidence: 'EXTRACTED', confidence_score: 1 },
      { source: 'src_a_ts', target: 'a_cls_run', relation: 'contains', confidence: 'EXTRACTED', confidence_score: 1 },
      { source: 'a_cls', target: 'a_cls_run', relation: 'method', confidence: 'EXTRACTED', confidence_score: 1 },
      { source: 'why', target: 'a_cls_run', relation: 'rationale_for', confidence: 'EXTRACTED', confidence_score: 1 },
      { source: 'a_free', target: 'a_cls_run', relation: 'calls', confidence: 'INFERRED', confidence_score: 0.6 },
    ],
  });
  const parent = Object.fromEntries(g.nodes.map((n) => [n.id, n.parent]));
  assert.equal(parent.src_a_ts, 'dir:src');
  assert.equal(parent.a_cls, 'src_a_ts');
  assert.equal(parent.a_cls_run, 'a_cls', 'method is more precise than contains: the method lives in the class');
  assert.equal(parent.a_free, 'src_a_ts', 'a symbol without contains goes into its source_file');
  assert.equal(parent.why, 'a_cls_run', 'a rationale sits on the thing it explains');
  assert.equal(parent.idea, 'file:README.md', 'a file box is added when the file itself is not a node');
  assert.equal(parent.floating, 'group:concept');
  const calls = g.edges.find((e) => e.kind === 'calls')!;
  assert.equal(calls.weight, 0.6, 'confidence_score becomes the edge width');
  assert.ok(g.edges.some((e) => e.kind === 'contains' && e.target === 'a_cls_run'), 'a second parent is not lost; it stays as an edge');
});

test('external contains relations round-trip as ordinary edges with their source kind', () => {
  const notes = {entities: ['a','b'].map(name => ({name,entityType:'note'})),
    relations: ['contains','also_contains'].map(relationType => ({from:'a',to:'b',relationType}))};
  const result = adapt([{path:'memory.json',text:JSON.stringify(notes)}]);
  const edges = JSON.parse(result.sources[0].text).edges;
  assert.equal(edges.length,2);
  assert.equal(edges[0].originalKind,'contains');
  assert.notEqual(edges[0].kind,'contains');
  assert.notEqual(edges[0].kind,edges[1].kind);
});

test('Understand-Anything: architecture layers become boxes, contains is read as containment, backward edges flip', () => {
  const g = convertUnderstand({
    version: '1.0.0', project: { name: 'demo' },
    nodes: [
      { id: 'file:src/x.ts', type: 'file', name: 'x.ts', filePath: 'src/x.ts', summary: 'X', tags: ['a'], complexity: 'simple' },
      { id: 'function:src/x.ts:f', type: 'function', name: 'f', filePath: 'src/x.ts', lineRange: [3, 9], summary: 'F', tags: [], complexity: 'simple' },
      { id: 'file:lib/y.ts', type: 'file', name: 'y.ts', filePath: 'lib/y.ts', summary: 'Y', tags: [], complexity: 'simple' },
    ],
    edges: [
      { source: 'file:src/x.ts', target: 'function:src/x.ts:f', type: 'contains', direction: 'forward', weight: 1 },
      { source: 'file:lib/y.ts', target: 'file:src/x.ts', type: 'imports', direction: 'backward', weight: 0.7 },
    ],
    layers: [{ id: 'layer:core', name: 'Core', description: 'core', nodeIds: ['file:src/x.ts'] }],
    tour: [],
  });
  const by = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
  assert.equal(g.name, 'demo');
  assert.equal(by['file:src/x.ts'].parent, 'ua-layer:layer:core');
  assert.equal(by['function:src/x.ts:f'].parent, 'file:src/x.ts');
  assert.equal(by['function:src/x.ts:f'].lines, '3–9');
  assert.equal(by['file:lib/y.ts'].parent, 'dir:lib', 'files outside any layer go into their folder by path');
  assert.equal(by['file:src/x.ts'].description, 'X');
  const imp = g.edges.find((e) => e.kind === 'imports')!;
  assert.deepEqual([imp.source, imp.target], ['file:src/x.ts', 'file:lib/y.ts']);
});

test('the format is detected from content, not file name; anything unrecognized is native {nodes, edges}', () => {
  const graphify = nativeJSON({ nodes: [{ id: 'a', label: 'a', file_type: 'code', source_file: 'a.py' }], links: [] });
  const ua = nativeJSON({ project: { name: 'p' }, layers: [], nodes: [{ id: 'a', type: 'file', name: 'a' }], edges: [] });
  const native = nativeJSON({ nodes: [{ id: 'a', label: 'a' }], edges: [] });
  assert.equal(adapt([{ path: 'whatever.json', text: graphify }]).adapter?.id, 'graphify');
  assert.equal(adapt([{ path: 'x.json', text: ua }]).adapter?.id, 'understand-anything');
  assert.equal(adapt([{ path: 'm.json', text: fs.readFileSync(path.join(FX, 'memory.jsonl'), 'utf8') }]).adapter?.id, 'memory');
  assert.equal(adapt([{ path: 'g.json', text: native }]).adapter, null);
  assert.equal(adapt([{ path: 'n.md', text: '# hi' }, { path: 'g.json', text: native }]).adapter, null, 'a folder with a native graph is not read as notes');
  assert.throws(() => adapt([], 'nope'), /Unknown format/);
});

test('Obsidian: folders are containment, [[wikilinks]] resolve by path or file name and are rewritten as node: links in the body', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-vault-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const imported = run('convert', path.join(FX, 'vault'), dir);
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout.trim(), path.join(dir, 'index.html'));
  const page = fs.readFileSync(imported.stdout.trim(), 'utf8');
  const payload = JSON.parse(page.match(/window\.__GLASSBRAIN__ = (.*);<\/script>/)![1]);
  const report = json('lint', dir);
  assert.deepEqual(payload.lint.findings, report.issues);
  assert.equal(report.format, 'native');
  const out = JSON.parse(fs.readFileSync(path.join(dir, 'graph.json'), 'utf8'));
  const by = nodesById(out);
  assert.ok(!('.obsidian/app' in by), 'dot directories are skipped');
  assert.equal(by['Projects/Alpha/Plan'].parent, 'dir:Projects/Alpha');
  assert.equal(by['Projects/Alpha/Plan'].kind, 'plan', 'frontmatter type becomes kind');
  assert.deepEqual(by['Projects/Alpha/Plan'].tags, ['project', 'q4']);
  assert.equal(by.Home.label, 'Home');
  assert.ok(!('layer' in by.Home), 'no layer is written unless one is declared');
  const edges = out.edges.map((e: any) => `${e.source}>${e.target}`).sort();
  assert.deepEqual(edges, [
    'Home>People/Ada', 'Home>Projects/Alpha/Plan', 'People/Ada>Projects/Alpha/Plan',
    'Projects/Alpha/Notes>Home', 'Projects/Alpha/Plan>People/Ada', 'Projects/Alpha/Plan>Projects/Alpha/Notes',
  ], '[[ada]] is case-insensitive, [[Plan#Goals]] drops the heading, relative .md links count; embeds and unresolved links are not connected');
  assert.match(by['People/Ada'].description, /\[Plan\]\(node:Projects\/Alpha\/Plan\)/);
});

test('memory: grouped by entityType, observations go into the detail', t => {
  const imported = run('convert', path.join(FX, 'memory.jsonl'));
  assert.equal(imported.status, 0, imported.stderr);
  const dir = path.dirname(imported.stdout.trim());
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  assert.ok(fs.statSync(imported.stdout.trim()).isFile());
  const out = JSON.parse(fs.readFileSync(path.join(dir, 'graph.json'), 'utf8'));
  const ada = nodesById(out).Ada;
  assert.equal(ada.parent, 'type:person');
  assert.equal(ada.description, '- Leads Alpha\n- Prefers short reviews');
  assert.deepEqual(out.edges.map((e: any) => e.kind), ['leads', 'uses']);
});

test('lint: one finding per defect with a stable code; schema, structure and cycles are errors', () => {
  const r = run('lint', path.join(FX, 'broken.json'));
  assert.equal(r.status, 1);
  for (const s of ['missing "id"', 'needs "source" + "target"', 'must be ≤ 1', 'parent cycle']) {
    assert.ok(r.stdout.includes(s), `printed ${s}`);
  }
  const j = JSON.parse(run('lint', path.join(FX, 'broken.json'), '--json').stdout);
  for (const code of ['schema', 'parent-error', 'dangling-edge']) {
    assert.ok(j.issues.some((i: any) => i.code === code), `reported ${code}`);
  }
  assert.equal(j.errors, j.issues.filter((i: any) => i.level === 'error').length);
  const ok = run('lint', path.join(FX, 'versions'));
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /2 versions/);
});

test('lint: errors fail, warnings need --strict, info never fails', () => {
  const lint = JSON.parse(run('lint', path.join(FX, 'lint'), '--json').stdout);
  const codes = new Set(lint.issues.map((i: any) => i.code));
  for (const code of ['schema', 'parent-error', 'children-conflict', 'field-conflict', 'dangling-edge', 'duplicate-edge']) {
    assert.ok(codes.has(code), `reported ${code}`);
  }
  assert.ok(lint.errors >= 5);
  assert.equal(lint.warnings, 1);
  assert.equal(lint.structure.nodes, 12);
  assert.ok(lint.structure.shape.unassessed > 0, 'incomplete kinds do not certify structural similarity');
  assert.ok(lint.structure.layers > 0, 'forest roots can be shown as floors');
  assert.equal(run('lint', path.join(FX, 'lint')).status, 1);
  const warn = JSON.parse(run('lint', path.join(FX, 'warn'), '--json').stdout);
  assert.equal(warn.errors, 0, 'a warning alone does not fail');
  assert.equal(run('lint', path.join(FX, 'warn')).status, 0);
  assert.match(run('lint', path.join(FX, 'warn')).stdout, /## Error \(0\)\n## Warn \(1\)/);
  assert.equal(run('lint', path.join(FX, 'warn'), '--strict').status, 1, '--strict makes warnings fail');

  // A clean graph reports zero for all three severity levels.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-clean-'));
  fs.writeFileSync(path.join(dir, 'graph.json'), nativeJSON({ nodes: [
    { id: 'r', label: 'R', parent: null },
    { id: 'x', label: 'X', parent: 'r', order: 1 },
    { id: 'y', label: 'Y', parent: 'r', order: 2 },
  ] }));
  const clean = run('lint', dir);
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout, '# Graph lint\n## Error (0)\n## Warn (0)\n## Info (0)\n');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('unordered: lint, structure pressure, explicit nonconsecutive grouping and repeated restructure preserve the flag',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gb-unordered-'));
  const file=path.join(dir,'graph.json');
  const doc={nodes:[{id:'r',unordered:true,children:[{id:'a'},{id:'b'},{id:'c'}]}],edges:[]};
  fs.writeFileSync(file,JSON.stringify(doc));
  const before=json('lint',file); assert.equal(before.errors,0); assert.equal(before.structure.ordered,false);
  assert.ok(json('tree',file).entries.filter((e:any)=>e.id!=='r').every((e:any)=>e.order===undefined));
  const ordered=path.join(dir,'ordered.json');fs.writeFileSync(ordered,JSON.stringify({...doc,nodes:[{...doc.nodes[0],unordered:false}]}));
  const after=json('lint',ordered); assert.equal(after.structure.ordered,true);
  assert.equal(before.structure.shape.peak,after.structure.shape.peak,'pressure measures structure regardless of order');
  const grouped=path.join(dir,'graph.restructured','graph.json');
  const plan=run('restructure',file,'--group','a,c');assert.equal(plan.status,0,plan.stderr);
  const nodes=nodesById(JSON.parse(fs.readFileSync(grouped,'utf8')));
  assert.equal(nodes.r.unordered,true);assert.equal(nodes.a.parent,nodes.c.parent);
  assert.equal(nodes[nodes.a.parent].unordered,true);
  assert.equal(run('restructure',ordered,'--group','a,c','--dry-run').status,2,'ordered grouping still requires consecutive members');
  const twice=path.join(dir,'graph.restructured','graph.restructured','graph.json');assert.equal(run('restructure',grouped).status,0);
  assert.deepEqual(JSON.parse(fs.readFileSync(twice,'utf8')).nodes,JSON.parse(fs.readFileSync(grouped,'utf8')).nodes);
  const invalid=path.join(dir,'invalid.json');fs.writeFileSync(invalid,JSON.stringify({nodes:[{id:'x',unordered:'true'}]}));
  assert.equal(run('lint',invalid).status,1);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('diff: counts added, removed, moved and edge changes; --exit-code exits 1 when anything changed', () => {
  const s = json('diff', path.join(FX, 'versions/1-first'), path.join(FX, 'versions/2-second'));
  assert.equal(s.nodes.added, 1);
  assert.equal(s.nodes.moved, 1);
  assert.deepEqual(s.edges, { added: 1, removed: 1, kept: 0 });
  const moved = s.changes.find((c: any) => c.kind === 'moved');
  assert.equal(moved.detail, 'A → D');
  const same = run('diff', path.join(FX, 'versions/1-first'), path.join(FX, 'versions/1-first'), '--exit-code', '--no-open');
  assert.equal(same.status, 0);
  assert.match(same.stdout, /No changes/);
  const diffr = run('diff', path.join(FX, 'versions/1-first'), path.join(FX, 'versions/2-second'), '--exit-code', '--no-open');
  assert.equal(diffr.status, 1);
});

test('edge-only edits affect diff output and exit status unless ignored', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-edge-change-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = [0.2, 0.8].map(weight => {
    const file = path.join(dir, weight + '.json');
    fs.writeFileSync(file, JSON.stringify({
      nodes: [{ id: 'a', children: [{ id: 'b' }] }],
      edges: [{ source: 'a', target: 'b', weight }],
    }));
    return file;
  });
  const summary = json('diff', ...files);
  assert.deepEqual(summary.edges, { added: 0, removed: 0, changed: 1, kept: 0 });
  assert.deepEqual(summary.edgeChanges, [{ kind: 'changed', source: 'a', target: 'b' }]);
  const report = run('diff', ...files, '--no-open', '--exit-code');
  assert.equal(report.status, 1);
  assert.match(report.stdout, /edges changed \(1\)/);
  const ignored = run('diff', ...files, '--no-open', '--exit-code', '--ignore', 'weight');
  assert.equal(ignored.status, 0);
  assert.match(ignored.stdout, /No changes/);
});

test('unsupported dry-run exits before touching an existing page', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-dry-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'report.html');
  fs.writeFileSync(file, 'existing page');
  const result = run('view', path.join(FX, 'versions/1-first'), '--out', file, '--no-open', '--dry-run');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--dry-run/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'existing page');
});

test('diff with git: <ref>:<path> reads from history, a single path = compare with HEAD', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-git-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.mkdirSync(path.join(dir, 'kg'));
  fs.copyFileSync(path.join(FX, 'versions/1-first/graph.json'), path.join(dir, 'kg/graph.json'));
  git('add', '.'); git('commit', '-qm', 'one');
  fs.copyFileSync(path.join(FX, 'versions/2-second/graph.json'), path.join(dir, 'kg/graph.json'));
  const inDir = (...a: string[]) => JSON.parse(execFileSync('node', [CLI, ...a, '--json'], { cwd: dir, encoding: 'utf8' }));
  assert.equal(inDir('diff', 'kg/graph.json').nodes.added, 1, 'working tree vs HEAD');
  assert.equal(inDir('diff', 'HEAD', 'kg').nodes.moved, 1, '<ref> <path> (a folder)');
  assert.equal(inDir('diff', 'HEAD:kg', 'kg').nodes.moved, 1, '<ref>:<path>');
  const sub = JSON.parse(execFileSync('node', [CLI, 'lint', 'HEAD:graph.json', '--json'], { cwd: path.join(dir, 'kg'), encoding: 'utf8' }));
  assert.equal(sub.versions[0].nodes, 3, 'paths are relative to the current directory, like ./ in git');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('only convert accepts external data and format overrides', () => {
  const input = path.join(FX, 'memory.jsonl');
  for (const cmd of ['view', 'lint', 'tree', 'fix', 'restructure', 'diff']) {
    const r = run(cmd, input, ...(cmd === 'diff' ? [input] : []));
    assert.equal(r.status, 2, cmd);
    assert.match(r.stderr, /glassbrain convert/);
    assert.equal(r.stdout, '');
  }
  assert.match(run('lint', path.join(FX, 'versions'), '--format', 'native').stderr, /convert option/);
});

test('convert shares the view strict gate and leaves readable JSON for repair', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-convert-strict-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const output = path.join(dir, 'native');
  const imported = run('convert', path.join(FX, 'warn'), output, '--strict');
  assert.equal(imported.status, 1, imported.stderr);
  assert.equal(imported.stdout, '');
  assert.ok(fs.existsSync(path.join(output, 'graph.json')));
  assert.equal(fs.existsSync(path.join(output, 'index.html')), false);
  assert.equal(run('view', output, '--strict').stderr, imported.stderr.split('\n').slice(1).join('\n'));
});

test('forcing native can import ambiguous file_type metadata and reopen the result', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-import-metadata-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'source.json');
  fs.writeFileSync(file, JSON.stringify({nodes: [{id:'a', file_type:'custom'}], edges:[]}));
  const out = path.join(dir, 'out');
  const imported = run('convert', file, out, '--format', 'native');
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(json('lint', out).versions[0].nodes, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out,'graph.json'),'utf8')).nodes[0].file_type, 'custom');
});

test('Git reads dotted and Unicode paths and uses profiles from the same revision', t => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-git-paths-')));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
  git('init', '-q');
  const pass = path.join(repo, '.ua', '1-pass');
  fs.mkdirSync(pass, { recursive: true });
  const filename = '\u56fe\u8c31.json';
  const file = path.join(pass, filename);
  fs.writeFileSync(file, JSON.stringify({ nodes: [{ id: 'a', kind: 'topic' }], edges: [] }));
  const profile = path.join(repo, '.ua', '_profile.json');
  fs.writeFileSync(profile, JSON.stringify({ nodePalette: { topic: '#123456' } }));
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'snapshot');
  fs.writeFileSync(profile, '{}');
  const report = (cmd: string, spec: string) => JSON.parse(execFileSync(process.execPath,
    [CLI, cmd, spec, '--json'], { cwd: repo, encoding: 'utf8' }));
  for (const spec of ['HEAD:.ua/1-pass', 'HEAD:./.ua/1-pass/' + filename]) {
    const lint = report('lint', spec);
    assert.equal(lint.versions[0].nodes, 1);
    assert.ok(!lint.issues.some((issue: {code: string}) => issue.code === 'uncolored-kind'));
  }
  assert.deepEqual(report('diff', file).changes, []);
});

test('restructure preserves an existing pass directory containing only a profile', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-protect-profile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'g.json');
  fs.copyFileSync(path.join(FX, 'versions/1-first/graph.json'), input);
  const target = path.join(dir, 'g.restructured');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, '_profile.json'), '{}\n');
  const result = run('restructure', input);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /output already exists/);
  assert.deepEqual(fs.readdirSync(target), ['_profile.json']);
  assert.equal(fs.readFileSync(path.join(target, '_profile.json'), 'utf8'), '{}\n');
});

test('view: writes a self-contained html (data inlined, </script> escaped) without opening a browser', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-view-'));
  const out = path.join(dir, 'page.html');
  const r = run(path.join(FX, 'versions'), '--out', out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, out + '\n');
  const html = fs.readFileSync(out, 'utf8');
  assert.match(html, /window\.__GLASSBRAIN__ = \{/);
  assert.equal((html.match(/^<script>/gm) ?? []).length, 2);
  assert.equal((html.match(/<\/script>/g) ?? []).length, 2, 'neither the data nor the bundle contains an early </script>');
  assert.ok(!/src=["']https?:/.test(html), 'no network');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('view and diff only launch the browser on explicit request, including in a terminal', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-open-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'page.html');
  const probe = path.join(dir, 'opener.cjs');
  // Record a launch synchronously without opening a native application on the test machine.
  fs.writeFileSync(probe, `
    Object.defineProperty(process.stdout, 'isTTY', { value: true });
    require('node:child_process').spawn = (_cmd, args) => {
      process.stderr.write('BROWSER ' + args.at(-1) + '\\n');
      return { on() { return this; }, unref() {} };
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const before = path.join(FX, 'versions/1-first');
  const after = path.join(FX, 'versions/2-second');
  const terminal = (...args: string[]) => spawnSync(process.execPath, ['--require', probe, CLI, ...args], { encoding: 'utf8' });
  const report = terminal('diff', before, after);
  assert.equal(report.status, 0, report.stderr);
  assert.doesNotMatch(report.stderr, /BROWSER /);
  assert.doesNotMatch(report.stdout, /\.html\n/);
  for (const args of [[before], ['diff', before, after]]) {
    for (const flags of [[], ['--no-open', '--open'], ['--open', '--no-open']]) {
      const result = terminal(...args, '--out', out, ...flags);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr.includes('BROWSER ' + out + '\n'), flags.at(-1) === '--open');
    }
  }
});

test('view: refuses to write a page when validation has errors (a page that exists has passed)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-gate-'));
  const out = path.join(dir, 'page.html');
  const r = run('view', path.join(FX, 'lint'), '--no-open', '--out', out);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /page not written/);
  assert.ok(!fs.existsSync(out));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tree: containment only, counts instead of leaves, relations on the node that has them', () => {
  const r = run('tree', path.join(FX, 'versions/2-second'));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), [
    '2-second  4 nodes · 1 edge · 1 root · depth 3 · 2 layers',
    '[1] A [a]',
    '├─ [1] B [b]  (uses::D)',
    '└─ [2] D [d]',
    '   └─ [1] C [c]',
  ]);
  const short = run('tree', path.join(FX, 'versions/2-second'), '--depth=2');
  assert.ok(short.stdout.includes('├─ [1] B [b]  (uses::D)'));
  assert.ok(!short.stdout.includes('C'), 'stopping above C');
  assert.ok(short.stdout.includes('D [d]  1 node below · 1 deep'), 'what a cut branch still holds');
});

test('tree: --path walks ancestors, --orphans lists roots, --json gives entries', () => {
  const p = run('tree', path.join(FX, 'versions/2-second'), '--path=d');
  assert.match(p.stdout, /path: A › D/);
  assert.match(p.stdout, /└─ \[1\] C/);
  const o = run('tree', path.join(FX, 'versions/2-second'), '--orphans');
  assert.match(o.stdout, /A  3 nodes/);
  assert.ok(!o.stdout.includes('├─'), 'a list, not a tree');
  const j = JSON.parse(execFileSync('node', [CLI, 'tree', path.join(FX, 'versions/2-second'), '--json'], { encoding: 'utf8' }));
  assert.equal(j.roots, 1);
  assert.ok(j.entries.some((e: any) => e.label === 'D' && e.nodes === 1));
  const missing = run('tree', path.join(FX, 'versions/2-second'), '--path=nope');
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /no node "nope"/);
});

test('tree: a deep graph is cut at the line limit and says how much is left', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-tree-'));
  const nodes = Array.from({ length: 260 }, (_, i) => ({ id: `n${i}`, label: `n${i}`, ...(i ? { parent: `n${i - 1}` } : {}) }));
  fs.writeFileSync(path.join(dir, 'graph.json'), nativeJSON({ nodes }));
  const r = run('tree', dir, '--depth=500');
  const lines = r.stdout.trim().split('\n');
  assert.ok(lines.length <= 204, `200 body lines plus three header lines and notice (got ${lines.length})`);
  assert.match(r.stdout, /more lines/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('help: authors handwrite JSON and split large graphs by branch', () => {
  const help = run('--help').stdout;
  assert.ok(help.includes('[ DATA ]\n  Handwrite your graph in JSON. Do not use a script to generate it.'));
  const structure = help.split('[ STRUCTURE ]\n')[1].split('\n[ APPEARANCE ]')[0];
  assert.ok(structure.includes('Each nonempty pass must form one tree after all files are combined.'));
  assert.ok(structure.includes('Within a pass, fragments with the same id fill missing fields.'));
  assert.ok(structure.includes('To expand a, start in a.json. Write its subtree in `nodes` and leave {"id":"a"} in the parent\'s `children`.'));
});

test('help: the example is valid JSON once the notes are stripped, and its edge has both ends', () => {
  const help = execFileSync('node', [CLI, '--help'], { encoding: 'utf8' });
  const tail = 'kind": "uses" } ] }';
  const start = help.indexOf('  { "nodes": [');
  const block = help.slice(start, help.indexOf(tail, start) + tail.length).replace(/^\s+/, '').replace(/\/\/[^\n]*/g, '');
  const g = JSON.parse(block);
  const ids = new Set(Object.keys(nodesById(g)));
  for (const e of g.edges) assert.ok(ids.has(e.source) && ids.has(e.target), 'no dangling edge in the example');
  assert.ok(block.includes('"children"'));
  assert.deepEqual(g.nodes[0].children.map((n:any)=>n.id),['login','db']);
  assert.ok(!/"(parent|order)"\s*:/.test(block));
});

test('children: conflicting lists block view; written order determines available floors', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gb-children-cli-'));
  fs.writeFileSync(path.join(dir,'a.json'),JSON.stringify({nodes:[{id:'r',children:[{id:'b'},{id:'a'}]}]}));
  fs.writeFileSync(path.join(dir,'b.json'),JSON.stringify({nodes:[{id:'r',children:[{id:'a'},{id:'b'}]}]}));
  const bad=run('lint',dir,'--json');assert.equal(bad.status,1);
  assert.ok(JSON.parse(bad.stdout).issues.some((i:any)=>i.code==='children-conflict'));
  assert.equal(run('view',dir,'--no-open','--out',path.join(dir,'bad.html')).status,1);
  fs.unlinkSync(path.join(dir,'b.json'));
  const good=json('lint',dir);assert.equal(good.errors,0);assert.equal(good.structure.layers,2);
  const outline=json('tree',dir);assert.equal(outline.entries.find((e:any)=>e.id==='b').order,1);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('restructure: a flat graph with paths gets a tree, written as a new file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-restruct-'));
  const file = path.join(dir, 'g.json');
  fs.writeFileSync(file, nativeJSON({ nodes: [
    { id: 'p1', label: 'A', kind: 'symbol', source_file: 'src/a.ts' },
    { id: 'p2', label: 'B', kind: 'constructor', source_file: 'src/a.ts' },
    { id: 'p3', label: 'C', kind: '__proto__', source_file: 'lib/b.ts' },
  ] }));
  const dry = run('restructure', file, '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Planned changes/);
  assert.match(dry.stdout, /top level → .*p1, p2/);
  assert.ok(!fs.existsSync(path.join(dir, 'g.restructured')), 'nothing written on --dry-run');

  const r = run('restructure', file);
  assert.equal(r.status, 0, r.stderr);
  const out = path.join(dir, 'g.restructured', 'graph.json');
  assert.ok(fs.existsSync(out), 'writes <name>.restructured/graph.json');
  const { nodePalette } = JSON.parse(fs.readFileSync(path.join(dir, 'g.restructured', '_profile.json'), 'utf8'));
  for (const kind of ['symbol', 'constructor', '__proto__']) assert.match(nodePalette[kind], /^#[a-f0-9]{6}$/i);
  const g = JSON.parse(fs.readFileSync(out, 'utf8'));
  const by = nodesById(g);
  const fileId = by.p1.parent;
  assert.equal(by.p2.parent, by.p1.parent, 'same file; explicit unordered siblings');
  assert.equal(by[fileId].label, 'a.ts');
  const folderId = by[fileId].parent;
  assert.equal(by[folderId].label, 'src');
  assert.equal(by[folderId].parent, 'root');
  assert.equal(by.root.parent, undefined);
  assert.ok(!JSON.stringify(g).includes('\"parent\"'));
  assert.ok(g.nodes[0].children.length > 0);
  const v = json('lint', out);
  assert.equal(v.errors, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('palette: a kind without a colour is a warning, and the fix is the JSON that colours it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-palette-'));
  fs.writeFileSync(path.join(dir, 'graph.json'), nativeJSON({ nodes: [
    { id: 'r', label: 'R', kind: 'folder', parent: null },
    { id: 'a', label: 'A', kind: 'note', parent: 'r' },
  ] }));
  const bad = JSON.parse(run('lint', dir, '--json').stdout);
  const finding = bad.issues.find((i: any) => i.code === 'uncolored-kind');
  assert.ok(finding, 'reported uncolored-kind');
  assert.equal(finding.level, 'warn');
  assert.equal(run('lint', dir).status, 0);
  assert.equal(run('lint', dir, '--strict').status, 1);
  assert.match(finding.fix, /nodePalette/);
  assert.match(run('lint', dir).stdout, /In `_profile.json`, edit `nodePalette`/);
  const bundle = path.join(dir, 'bundle.json');
  fs.writeFileSync(bundle, JSON.stringify({profile: {nodePalette: {}}, nodes: [{id:'x',kind:'note'}]}));
  assert.match(run('lint', bundle).stdout, /In `bundle.json`, edit `profile.nodePalette`/);
  fs.unlinkSync(bundle);

  fs.writeFileSync(path.join(dir, '_profile.json'), nativeJSON({ nodePalette: { folder: '#94a3b8', note: '#f59e0b' } }));
  const ok = json('lint', dir);
  assert.equal(ok.errors, 0, 'one colour per kind clears it');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('palette: one natural kind needs no vocabulary warning', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-onekind-'));
  const nodes = [{ id: 'r', label: 'R', kind: 'concept', parent: null as string | null }];
  for (let i = 0; i < 12; i++) nodes.push({ id: `n${i}`, label: `N${i}`, kind: 'concept', parent: 'r' });
  fs.writeFileSync(path.join(dir, 'graph.json'), nativeJSON({ nodes }));
  fs.writeFileSync(path.join(dir, '_profile.json'), nativeJSON({ nodePalette: { concept: '#6366f1' } }));
  const j = JSON.parse(run('lint', dir, '--json').stdout);
  assert.ok(!j.issues.some((i: any) => i.code === 'single-kind' || i.code === 'fragmented-kinds'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('layers: unordered runtime branches each provide one floor', () => {
  const text = nativeJSON({ nodes: [
    { id: 'r', label: 'R', parent: null },
    { id: 'a', label: 'A', parent: 'r' },
    { id: 'b', label: 'B', parent: 'r' },
    { id: 'c', label: 'C', parent: 'r' },
  ] });
  const model = parseSources([{ origin: 'x', text }], defineProfile({ id: 't' }));
  const floors = deriveLayers(model);
  assert.deepEqual(floors.layers.map((l: any) => l.id), ['a', 'b', 'c']);
  assert.equal(floors.layerOf.get('a'), 'a');
});

test('bundle: {profile, nodes, edges} is read back with its profile (an export is a valid input)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-bundle-'));
  const nodes = [
    { id: 'r', label: 'R', kind: 'folder', parent: null },
    { id: 'a', label: 'A', kind: 'note', parent: 'r', order: 1 },
    { id: 'b', label: 'B', kind: 'note', parent: 'r', order: 2 },
    { id: 'c', label: 'C', kind: 'note', parent: 'r', order: 3 },
  ];
  const bundle = { profile: { nodePalette: { folder: '#94a3b8', note: '#f59e0b' } }, nodes, edges: [] };
  const file = path.join(dir, 'export.json');
  fs.writeFileSync(file, nativeJSON(bundle));
  const j = json('lint', file);
  assert.equal(j.errors, 0, 'the profile inside the bundle is used');
  assert.equal(j.structure.layers, 3, 'and the order inside it opens three floors');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('view without a path fails (exit 2) instead of printing help and looking successful', () => {
  const r = run('view', '--no-open');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /view needs exactly one <path>/);
});

test('anything unreadable gets a plain-language message and exit code 2', () => {
  const r = run('lint', 'no/such/thing.json');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /No such file, folder or git path/);
});

test('flags: a typo is an error (exit 2), not silently ignored; values may contain "="', () => {
  const r = run('lint', path.join(FX, 'versions'), '--strcit');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown option --strcit/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-flags-'));
  const out = path.join(dir, 'a=b.html');
  assert.equal(run('view', path.join(FX, 'versions'), '--no-open', `--out=${out}`).status, 0);
  assert.ok(fs.existsSync(out));
});

test('versions: a README next to or inside the version folders is not read and does not turn them into one graph', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-readme-'));
  fs.cpSync(path.join(FX, 'versions'), dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# notes');
  const r = run('lint', dir);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /2 versions/);
  assert.match(r.stderr, /not read: README\.md/);
});

test('numbered pass directories and files inherit the shared graph palette',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gb-pass-profile-'));
  const pass=path.join(dir,'2-filled');fs.mkdirSync(pass);
  fs.writeFileSync(path.join(dir,'_profile.json'),nativeJSON({nodePalette:{book:'#6366f1'}}));
  const file=path.join(pass,'graph.json');fs.writeFileSync(file,nativeJSON({nodes:[{id:'root',kind:'book',parent:null}]}));
  assert.equal(json('lint',pass).errors,0);
  assert.equal(json('lint',file).errors,0);
  fs.writeFileSync(file,nativeJSON({profile:{nodePalette:{other:'#f59e0b'}},nodes:[{id:'root',kind:'other',parent:null}]}));
  assert.equal(json('lint',file).errors,0,'bundled palette wins over adjacent/inherited palette');
  fs.rmSync(dir,{recursive:true,force:true});
});

test('mixed leaf roles are advisory and keep their original reading order', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbrain-fanout-'));
  const file = path.join(dir, 'graph.json');
  const nodes = [{id:'r',label:'R',kind:'root',parent:null},...Array.from({length:11},(_,i)=>({id:`n${i}`,label:`N${i}`,kind:i<6?'person':'event',parent:'r',order:i+1}))];
  fs.writeFileSync(file,nativeJSON({nodes,edges:[]}));
  fs.writeFileSync(path.join(dir,'_profile.json'),nativeJSON({nodePalette:{root:'#64748b',person:'#6366f1',event:'#f59e0b'}}));
  const result = run('lint',file,'--json');
  assert.equal(result.status,0);
  assert.equal(run('lint',file,'--strict').status,0);
  const finding = JSON.parse(result.stdout).issues.find((i:any)=>i.code==='bad-structure');
  assert.equal(finding.level,'info');assert.ok(finding.fix.includes(file));assert.ok(!finding.fix.includes('<path>'));
  const html=path.join(dir,'blocked.html');
  assert.equal(run('view',file,'--out',html,'--no-open').status,0);assert.ok(fs.existsSync(html));
  const plan=JSON.parse(run('restructure',file,'--dry-run','--json').stdout);
  assert.ok(plan.suggestions.some((s:any)=>s.members.length===6));
  // Five is advice: a homogeneous natural collection has no mathematical inconsistency.
  fs.writeFileSync(file,nativeJSON({nodes:nodes.map(n=>n.id==='r'?n:{...n,kind:'person'}),edges:[]}));
  assert.equal(run('lint',file).status,0);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('help retains the compact template and example line count',()=>{
  const old=fs.readFileSync(path.join(FX,'help-alpha5.txt'),'utf8').trimEnd();
  assert.doesNotMatch(run('--help').stdout,/unordered/);
  const current=run('--help').stdout.trimEnd();
  assert.equal(current.split('\n').length,old.split('\n').length-1);
  assert.deepEqual(current.match(/^\[ .* \]$/gm),old.match(/^\[ .* \]$/gm));
  const example=(s:string)=>s.slice(s.indexOf('    { "nodes"'),s.indexOf('\n\n  GUIDELINES')).split('\n').length;
  assert.equal(example(current),example(old));
  assert.equal(current.match(/^    \* /gm)!.length,old.match(/^    \* /gm)!.length-2);
});

test('convert preserves native passes, palettes, ids and edges; repeated export is stable and never overwrites',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gb-convert-passes-'));
  const old=path.join(dir,'old');fs.mkdirSync(old);
  const profile={nodePalette:{topic:'#6366f1'}};
  fs.writeFileSync(path.join(old,'_profile.json'),JSON.stringify(profile));
  for(const name of ['1-first','2-next']) {
    fs.mkdirSync(path.join(old,name));
    fs.writeFileSync(path.join(old,name,'graph.json'),JSON.stringify({nodes:[{id:'r',children:[{id:'a',kind:'topic',note:name},{id:'b',note:'B'}]}],edges:[{source:'a',target:'b',kind:'uses',proof:{text:'keep'}}]}));
  }
  const localProfile={...profile,appearance:{defaultView:'flow'}};
  fs.writeFileSync(path.join(old,'2-next','_profile.json'),JSON.stringify(localProfile));
  const out=path.join(dir,'out');
  assert.equal(run('convert',old,out,'--format','native').status,0);
  assert.equal(run('lint',out).status,0);
  const g=JSON.parse(fs.readFileSync(path.join(out,'2-next','graph.json'),'utf8'));
  assert.deepEqual(g.nodes[0].children.map((n:any)=>n.id),['a','b']);
  assert.equal(g.nodes[0].children[0].note,'2-next');assert.deepEqual(g.edges[0].proof,{text:'keep'});
  assert.deepEqual(g.profile,localProfile);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out,'2-next','_profile.json'),'utf8')),localProfile);
  const twice=path.join(dir,'twice');assert.equal(run('convert',out,twice).status,0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(twice,'2-next','graph.json'),'utf8')),g);
  const saved=fs.readFileSync(path.join(out,'2-next','graph.json'),'utf8');
  assert.equal(run('convert',old,out).status,2);assert.equal(fs.readFileSync(path.join(out,'2-next','graph.json'),'utf8'),saved);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('invalid profiles return structured schema errors and no HTML', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-invalid-profile-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify({nodes:[{id:'r', kind:'topic'}]}));
  for (const profile of [null, false, 'bad', {nodePalette:{topic:42}}]) {
    fs.writeFileSync(path.join(dir, '_profile.json'), JSON.stringify(profile));
    const result = run('lint', dir, '--json');
    assert.equal(result.status, 1);
    assert.ok(JSON.parse(result.stdout).issues.some((f:any) => f.code === 'schema' && f.where === '_profile.json'));
    const file = path.join(dir, 'review.html');
    assert.equal(run('view', dir, '--out', file, '--no-open').status, 1);
    assert.equal(fs.existsSync(file), false);
  }
});

test('historical dangling edges block export while quality warnings only describe the latest pass', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-pass-errors-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  for (const name of ['1-first','2-fixed']) {
    fs.mkdirSync(path.join(dir,name));
    const old = name === '1-first';
    fs.writeFileSync(path.join(dir,name,'graph.json'),JSON.stringify({
      nodes: [{id:'r', ...(old ? {kind:'old'} : {})}],
      edges: old ? [{source:'r',target:'missing'}] : [],
    }));
  }
  const result = run('lint',dir,'--json');
  assert.equal(result.status,1);
  const findings=JSON.parse(result.stdout).issues;
  assert.ok(findings.some((f:any)=>f.code==='dangling-edge' && f.where==='1-first/graph.json'));
  assert.ok(!findings.some((f:any)=>f.code==='uncolored-kind'));
  assert.equal(run('view',dir,'--out',path.join(dir,'review.html'),'--no-open').status,1);
});

test('lint groups repeated repairs without hiding different counts, attributes, or files', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-grouped-report-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const edges = Array.from({length: 18}, (_, i) => ({ source: 'root', target: 'n' + i, kind: 'uses', label: 'original' }));
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({nodes: [{id:'root', children:edges.map(e => ({id:e.target}))}], edges}));
  fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify({edges: [...edges.slice(0, 17), {...edges[17], label:'other'}, edges[16]]}));
  const brief = run('lint', dir);
  assert.equal(brief.status, 0);
  assert.match(brief.stdout, /16 edges, 2 copies each/);
  assert.match(brief.stdout, /1 edge, 3 copies each[^\n]*Remove 2 identical copies/);
  assert.match(brief.stdout, /`root` → `n17` · `uses`, field `label`/);
  assert.match(brief.stdout, /in `a.json`, `b.json`/);
  const full = run('lint', dir, '--all');
  assert.equal(full.stdout, brief.stdout);
  for (const edge of edges) assert.match(full.stdout, new RegExp('\\b' + edge.target + '\\b'));
  const found = json('lint', dir).issues;
  assert.equal(found.filter((f:any) => f.code === 'duplicate-edge').length, edges.length);
});

test('fix previews a whole pass, preserves conflicting evidence and is idempotent', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gb-fix-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const input = path.join(dir,'draft.json');
  const nodes = [{id:'a', kind:'topic', children:Array.from({length:8},(_,i)=>({id:'b'+i}))}];
  const edge = {source:'a', target:'missing', kind:'mentions', evidence:4};
  const edges = [edge,{...edge,evidence:5}];
  fs.writeFileSync(input,JSON.stringify({nodes,edges}));
  const dry = json('fix',input,'--dry-run');
  assert.equal(dry.pass,'draft-fix');
  assert.deepEqual(fs.readdirSync(dir),['draft.json']);
  const result = json('fix',input);
  assert.deepEqual(result.repairs,dry.repairs);
  assert.equal(run('lint',result.output,'--strict').status,0);
  const graph = JSON.parse(fs.readFileSync(result.output,'utf8'));
  assert.deepEqual(graph.nodes[0].children.find((n:any) => n.id === 'a').children.map((n:any) => n.id), nodes[0].children.map(n => n.id));
  assert.deepEqual(graph.edges[0].sourceRecords,edges);
  assert.deepEqual(json('fix',result.output).changed,false);
  assert.deepEqual(JSON.parse(fs.readFileSync(input,'utf8')),{nodes,edges});
  assert.equal(json('fix',input).pass,'draft-fix-2');
});

test('width warnings can remain when a new level would transfer the problem to shape', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-fix-sections-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'graph.json');
  const sections = [4, 4, 3, 1, 1, 3, 4, 4].map((count, i) => ({
    id: 's' + i, kind: 'section',
    children: Array.from({ length: count }, (_, j) => ({ id: i + '-' + j, kind: 'topic' })),
  }));
  fs.writeFileSync(file, JSON.stringify({nodes:[{id:'book', kind:'section', children:sections}]}));
  const result = run('fix', file, '--json');
  assert.equal(result.status, 1);
  const fixed = JSON.parse(result.stdout);
  assert.ok(fixed.repairs['uncolored-kind'], 'safe edits still produce a pass');
  assert.equal(fixed.repairs['too-many-children'], undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(fixed.output, 'utf8')).nodes[0].children.map((n:any) => n.id), sections.map(n => n.id));
  assert.equal(run('lint', fixed.output, '--strict').status, 1);
  assert.equal(JSON.parse(run('fix', fixed.output, '--json').stdout).changed, false);
});

test('shape repair considers every adjacent pair when the closest suggestions are separated', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-fix-shapes-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'graph.json');
  const children = ['topic', 'event', 'topic', 'topic'].map((kind, i) => ({id:'n'+i, kind, children:[{id:i+'-a',kind:'leaf'},{id:i+'-b',kind:'leaf'}]}));
  fs.writeFileSync(file, JSON.stringify({nodes:[{id:'p', kind:'topic', children}]}));
  const fixed = json('fix', file);
  assert.match(fixed.repairs['bad-structure'][0], /children `n2`, `n3` in that order/);
  const group = nodesById(JSON.parse(fs.readFileSync(fixed.output,'utf8')));
  assert.equal(group.n2.parent, group.n3.parent);
});

test('duplicate records do not inflate kind counts during repair', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-fix-kinds-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'graph.json');
  const edges = Array.from({length:9}, (_, i) => ({source:'a', target:'b', kind:'k'+i}));
  fs.writeFileSync(file, JSON.stringify({nodes:[{id:'a'},{id:'b'}], edges:[...edges, edges[0]]}));
  const fixed = json('fix', file);
  assert.deepEqual(JSON.parse(fs.readFileSync(fixed.output,'utf8')).edges, edges);
  assert.equal(fixed.repairs['fragmented-kinds'], undefined);
});

test('fix repairs recoverable source records and refuses an unreadable fragment', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gb-fix-source-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'draft.json');
  fs.copyFileSync(path.join(FX,'broken.json'),file);
  const result = json('fix',file);
  assert.equal(run('lint',result.output,'--strict').status,0);
  const fixed = JSON.parse(fs.readFileSync(result.output,'utf8'));
  assert.equal(fixed.edges.length,2);
  assert.deepEqual(fixed.edges[1].sourceValue,{field:'weight',value:3});
  assert.ok(Object.values(nodesById(fixed)).some(n => n.label === 'no id'));
  fs.writeFileSync(file,'{"nodes":');
  const blocked = run('fix',file);
  assert.equal(blocked.status,1);
  assert.match(blocked.stdout,/Apply blocked/);
  assert.ok(!fs.existsSync(path.join(dir,'draft-fix-2')));
});

test('a fixed numbered pass uses its own palette when the collection reopens', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gb-fix-versions-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  for (const name of ['1-draft','2-edited']) {
    const folder = path.join(dir,name);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder,'graph.json'),JSON.stringify({nodes:[{id:'item',kind:'topic'}]}));
  }
  const plan = json('fix',dir,'--dry-run');
  assert.equal(plan.pass,'3-edited-fix');
  assert.deepEqual(json('fix',dir).repairs,plan.repairs);
  assert.equal(run('lint',dir,'--strict').status,0);
  assert.equal(json('fix',dir).changed,false);
  assert.equal(run('lint',path.join(dir,'2-edited'),'--strict').status,1);
});

test('fix keeps source and profile repairs under their respective schema finding', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-schema-preview-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify({ nodes: [{ id: 'n', data: { label: 'Name' } }] }));
  fs.writeFileSync(path.join(dir, '_profile.json'), JSON.stringify({ singleRoot: true }));
  const preview = run('fix', dir, '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  const [errors, warnings] = preview.stdout.split('## Warn');
  assert.match(errors, /Move `label` to the top level/);
  assert.doesNotMatch(errors, /Remove retired `singleRoot`/);
  assert.match(warnings, /Remove retired `singleRoot`/);
  assert.doesNotMatch(warnings, /Move `label` to the top level/);
});

test('one root per composed pass: report actual roots, block export, and fix in a separate pass', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-root-contract-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'book');
  fs.mkdirSync(input);
  const skeleton = path.join(input, 'skeleton.json');
  const details = path.join(input, 'details.json');
  fs.writeFileSync(skeleton, JSON.stringify({ nodes: [{ id: 'root', children: [{ id: 'people' }] }] }));
  const fragments = { nodes: [{ id: 'people', label: 'People' }, { id: 'root-2', label: 'Jia Mu' }] };
  fs.writeFileSync(details, JSON.stringify(fragments));
  const lint = run('lint', input, '--json');
  assert.equal(lint.status, 1);
  const [issue] = JSON.parse(lint.stdout).issues;
  assert.equal(issue.code, 'multiple-roots');
  assert.deepEqual(new Set(issue.facts.roots), new Set(['root', 'root-2']));
  const html = path.join(dir, 'book.html');
  assert.equal(run('view', input, '--no-open', '--out', html).status, 1);
  assert.ok(!fs.existsSync(html));
  assert.notEqual(run('convert', input).status, 0);
  const dry = json('fix', input, '--dry-run');
  assert.ok(!fs.existsSync(path.join(dir, dry.pass)));
  const applied = json('fix', input);
  assert.deepEqual(applied.repairs, dry.repairs);
  const fixed = JSON.parse(fs.readFileSync(applied.output, 'utf8'));
  assert.deepEqual(fixed.nodes.map((n: any) => n.id), ['root-3']);
  assert.deepEqual(fixed.nodes[0].children.map((n: any) => n.id), issue.facts.roots);
  assert.equal(nodesById(fixed).people.parent, 'root');
  assert.equal(run('lint', applied.output, '--strict').status, 0);
  assert.equal(json('fix', applied.output).changed, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(details, 'utf8')), fragments);
  // The same two top-level detail records are valid once both have a placement.
  fs.writeFileSync(skeleton, JSON.stringify({ nodes: [{ id: 'root', children: [{ id: 'people', children: [{ id: 'root-2' }] }] }] }));
  assert.equal(run('view', input, '--no-open', '--out', html).status, 0);
  assert.ok(fs.existsSync(html));
});

test('a fragmented vocabulary keeps every distinct relation even alongside fixable errors', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gb-kind-review-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'graph.json');
  const kinds = ['loves','marries', ...Array.from({length:12}, (_,i) => 'role'+i)];
  const edges = kinds.map(kind => ({source:'a', target:'b', kind}));
  fs.writeFileSync(file, JSON.stringify({nodes:[{id:'a'},{id:'b'}],edges}));
  const result = run('fix',file,'--json');
  assert.equal(result.status,1);
  const pass = JSON.parse(result.stdout);
  assert.ok(pass.remaining.some((f:any) => f.code==='fragmented-kinds' && f.level==='warn'));
  const graph = JSON.parse(fs.readFileSync(pass.output,'utf8'));
  assert.equal(graph.nodes.length,1);
  assert.deepEqual(graph.edges.map((e:any) => e.kind),kinds);
  const again = JSON.parse(run('fix',pass.output,'--json').stdout);
  assert.equal(again.changed,false);
  assert.equal(again.output,undefined);
});

test('fix preserves both authored roster forms and reduces genuinely high fanout', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gb-roster-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'graph.json');
  fs.writeFileSync(path.join(dir,'_profile.json'), JSON.stringify({nodePalette:{book:'#123456',major:'#e10000',person:'#009966',group:'#222222'}}));
  const roster = Array.from({length:12}, (_,i) => ({id:'p'+i,kind:i<2?'major':'person'}));
  for (const children of [roster, [{id:'principal',kind:'group',children:roster.slice(0,2)}, {id:'ensemble',kind:'group',children:roster.slice(2)}]]) {
    fs.writeFileSync(file, JSON.stringify({nodes:[{id:'book',kind:'book',children}]}));
    assert.equal(json('fix',file).changed,false);
  }
  const large = Array.from({length:30}, (_,i) => ({id:'item'+i,kind:'person'}));
  fs.writeFileSync(file, JSON.stringify({nodes:[{id:'book',kind:'book',children:large}]}));
  const fixed = json('fix',file);
  assert.ok(fixed.repairs['too-many-children'].length);
  assert.equal(run('lint',fixed.output,'--strict').status,0);
  const byId = nodesById(JSON.parse(fs.readFileSync(fixed.output,'utf8')));
  assert.ok(large.every(n => byId[n.id].kind === n.kind));
  assert.equal(json('fix',fixed.output).changed,false);
});
