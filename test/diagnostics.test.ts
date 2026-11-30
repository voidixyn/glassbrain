import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { layerView, parseSources } from '../dist/core.js';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-diagnostics-'));
after(() => fs.rmSync(dir, {recursive:true, force:true}));
await build({stdin:{contents:"export * from './cli/model'; export {lintText} from './src/prompts/lint'; export {checksText} from './src/lint-report';",resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',outfile:path.join(dir,'model.mjs')});
const { inspectGraph, inspectProfile, profileFromJson, lint, openingView, lintText, checksText } = await import(pathToFileURL(path.join(dir,'model.mjs')).href);
const sources = [{origin:'graph.json',text:JSON.stringify({nodes:[{id:'root',kind:'root',children:Array.from({length:12},(_,i)=>({id:`n${i}`,kind:`k${i}`}))}],edges:[{source:'n0',target:'root',kind:'ref'}]})}];
const profileJson = {nodePalette:{root:'#6366f1'},layers:[]};
const profile = profileFromJson('test', profileJson);
const model = parseSources(sources,profile);

test('only explicit view names change the opening layout', () => {
  const flow = { appearance: { defaultView: 'flow' } };
  const layers = { appearance: { defaultView: 'layers' } };
  assert.deepEqual(inspectProfile(flow), []);
  assert.deepEqual(inspectProfile(layers), []);
  assert.deepEqual(openingView(flow), { flow: true, planes: false });
  assert.deepEqual(openingView(layers), { planes: true });
  for (const value of [undefined, null, 'typo', false, 7, {}]) {
    const json = { appearance: { defaultView: value } };
    assert.deepEqual(inspectProfile(json), []);
    assert.deepEqual(openingView(json), { planes: false });
  }
  assert.deepEqual(openingView(null), { planes: false });
});

test('CLI and browser share all findings, including file/profile issues and three levels', () => {
  const browser = [...inspectProfile(profileJson),...inspectGraph(model,profile,sources,{where:'demo'})];
  const cli = lint({title:'demo',format:'native',profile:profileJson,metaErrors:[],ignored:[],versions:[{name:'current',sources}],raw:[{version:'current',files:sources.map(s=>({path:s.origin,text:s.text}))}]});
  const sorted = (xs:any[]) => xs.map(x=>JSON.stringify(x)).sort();
  assert.deepEqual(sorted(browser),sorted(cli));
  assert.ok(browser.some((f:any)=>f.code==='fragmented-kinds' && f.level==='warn'));
  assert.ok(browser.some((f:any)=>f.code==='uncolored-kind' && f.level==='warn'));
  assert.ok(!browser.some((f:any)=>f.code==='too-many-children'), 'twelve leaf entries fit');
  const broken=[{origin:'bad.json',text:'{'}];
  const findings=inspectGraph(parseSources(broken),profile,broken,{where:'demo'});
  assert.equal(findings.filter((f:any)=>f.level==='error').length,1,'parse errors are not duplicated');
});

test('layer projection hides anchor edges without deleting them or reporting a missing endpoint', () => {
  const projected=layerView(model,'root');
  assert.equal(projected.index.has('root'),false);
  assert.equal(projected.edges.length,0);
  assert.equal(model.edges.length,1);
  assert.ok(!inspectGraph(model,profile,sources,{where:'demo'}).some((f:any)=>f.code==='dangling-edge'));
  assert.equal(layerView(model,undefined),model);
  assert.equal(model.nodes.length,13);
});

test('real missing endpoints remain errors and sparse descriptions remain information', () => {
  const input=[{origin:'graph.json',text:JSON.stringify({nodes:Array.from({length:20},(_,i)=>({id:`n${i}`})),edges:[{source:'n0',target:'missing'}]})}];
  const findings=inspectGraph(parseSources(input),profile,input,{where:'demo'});
  assert.ok(findings.some((f:any)=>f.code==='dangling-edge' && f.level==='error'));
  assert.ok(findings.some((f:any)=>f.code==='missing-leaf-descriptions' && f.level==='info'));
});

test('the latest viewer snapshot carries exactly the default CLI report across passes', () => {
  const input = path.join(dir, 'passes');
  for (const pass of ['1-draft', '2-filled']) {
    const folder = path.join(input, pass);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'graph.json'), JSON.stringify({
      nodes: [{ id: 'p', label: 'Parent', children: [{ id: 'q', label: 'Same label' }, { id: 's', label: 'Same label' }, ...Array.from({length:20}, (_,i) => ({id:'leaf'+i}))] }],
      edges: ['q','q','s','s'].map(target => ({source:'p',kind:'sees',target})),
    }));
  }
  const cli = path.resolve('dist/cli/glassbrain.js');
  const page = path.join(dir, 'checks.html');
  const view = spawnSync(process.execPath, [cli, 'view', input, '--out', page], {encoding:'utf8'});
  const stdout = execFileSync(process.execPath, [cli, 'lint', input], {encoding:'utf8'});
  const payload = JSON.parse(fs.readFileSync(page, 'utf8').match(/window\.__GLASSBRAIN__ = (.*);<\/script>/)![1]);
  assert.match(stdout, /## Info \(1\)/);
  assert.equal(view.status, 0, view.stderr);
  assert.equal(view.stdout, page + '\n');
  assert.ok(view.stderr.includes(stdout));
  assert.equal(lintText(payload.lint.findings, payload.versions.length), stdout);
  assert.match(stdout, /From node ID `p`: `sees` → `q`, `s`/);
  assert.doesNotMatch(stdout, /Same label/);

  const first = path.join(input, '1-draft');
  execFileSync(process.execPath, [cli, 'diff', input, first, '--no-open', '--out', page]);
  const compared = JSON.parse(fs.readFileSync(page, 'utf8').match(/window\.__GLASSBRAIN__ = (.*);<\/script>/)![1]);
  assert.deepEqual(compared.versions.map((v: { input: string }) => v.input), [path.join(input, '2-filled'), first]);
});

test('structure warnings show escaped parent IDs and keep the repair plan in fix', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { renderMarkdown } = await import('../dist/internal.js');
  const ids = ['`odd` **ID**', '![image](https://example.org/i)'];
  const report = lintText(ids.map(node => ({
    level: 'warn', code: 'bad-structure', node, facts: { closest: { a: 'first-child', b: 'second-child' } },
  })));
  const rendered = renderToStaticMarkup(renderMarkdown(report) as any);
  for (const id of ids) assert.ok(rendered.includes('<code>' + id + '</code>'));
  assert.match(rendered, /<strong>bad-structure<\/strong> \(2\).*Parent node IDs:/);
  assert.doesNotMatch(rendered, /<img |first-child|second-child|glassbrain (tree|fix)/);
});

test('data review is opt-in and independent of lint policy, even for matching codes', async () => {
  const { defineProfile, validateModel, validateModelBySource } = await import('../dist/core.js');
  const clean = validateModelBySource(model, defineProfile({ id: 'plain' }));
  assert.equal(clean.review, undefined);
  assert.equal(checksText(clean), lintText([]));
  const reviewed = validateModelBySource(model, defineProfile({id:'reviewed', validate: () => []}));
  assert.match(checksText(reviewed), /^# Data review \(0\)\n\n# Graph lint/);

  const problem = {kind:'schema', group:'Conflicting claims', level:'error' as const,
    edge:{source:'claim A',target:'claim B'}, message:'The claims disagree.', fix:'Verify the source.'};
  const profile = defineProfile({id:'claims', validate:() => [problem]});
  const checks = validateModelBySource(model, profile, [{kind:'schema', level:'error', message:'Missing field.'}]);
  const [review, lint] = checksText(checks).split('# Graph lint');
  assert.match(review, /\*\*schema\*\* \(1\) — Conflicting claims/);
  assert.match(review, /Edge `claim A` → `claim B` — The claims disagree/);
  assert.match(review, /Verify the source/);
  assert.doesNotMatch(review, /Blocks export|strict|Missing field/);
  assert.match(lint, /## Error \(1\)/);
  assert.match(lint, /Missing field/);
  assert.deepEqual(validateModel(model, profile), [problem]);
});
