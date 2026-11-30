/* demo bundle: one self-contained index.html, double-click to open, no server needed.
 *
 * Data is inlined in the page (`window.__GB_DATA__`), because under `file://` fetching files from the same folder
 * is rejected as cross-origin; likewise **main-thread layout must work**, so the page picks its own pool.
 * GraphCanvas uses the same main-thread layout runner under file:// and HTTP.
 *
 *   node demo/build.mjs            → demo/dist/index.html      to look at locally: everything under data/demo/
 *   node demo/build.mjs --public   → demo/dist/public.html and site/index.html (public datasets)
 *
 * **The public build only trusts the allowlist, not .gitignore.** Whatever you keep in data/demo/ locally (your own data, never
 * committed) a full build inlines into the page word for word. So the published one takes only the datasets named below:
 * a new publishable dataset must be named here.
 */
const PUBLIC = ['boards', 'agent-stack', 'flask', 'agent-plan', 'how-agents-work', 'citations', 'graphify-flask', 'mcp-wiki', 'glassbrain-src'];
const isPublic = process.argv.includes('--public');
import esbuild from 'esbuild';
import { readingDocument, graphStats } from './readable.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, 'demo/dist');
fs.mkdirSync(out, { recursive: true });

/* Data = <project>/<version>/**.json under data/demo/ (a project root may have a _profile.json), plus diffable.json.
 * Adding data only takes another folder (registered in diffable.json if needed); this script does not change.
 * A local diffable.local.json (groups for local data) and demo/host.local.ts (see host.ts) join the full build only. */
const root_demo = path.join(root, 'data/demo');
const data = {};
const walk = (dir, rel = '') => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(abs, r);
    // .jsonl / .md only inside a version folder (another tool's format, see below), never a project's RUN.md
    else if (e.name.endsWith('.json') || (/\.(jsonl|md)$/.test(e.name) && r.split('/').length > 2)) data[r] = fs.readFileSync(abs, 'utf8');
  }
};
if (isPublic) {
  for (const project of PUBLIC) walk(path.join(root_demo, project), project);
  data['diffable.json'] = fs.readFileSync(path.join(root_demo, 'diffable.json'), 'utf8');
} else walk(root_demo);

/* A project whose `_profile.json` says `"demo": { "convert": true }` ships in another tool's format (Graphify's graph.json, an MCP
 * memory.jsonl, a folder of markdown notes), as that tool wrote it, and is converted here by the same adapters the CLI uses. The
 * adapter's profile goes under the project's own `_profile.json` (which then only needs its `demo` block). Opt-in, so data that a
 * host profile parses is never second-guessed. */
const { adapt, mergeProfile, load, parseSources, profileFromJson } = await import('data:text/javascript;base64,' + Buffer.from((await esbuild.build({
  stdin: { contents: "export {adapt} from './adapters/index'; export {mergeProfile,load} from './cli/load'; export {parseSources} from './src/profile'; export {profileFromJson} from './cli/model'", resolveDir: root },
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
})).outputFiles[0].text).toString('base64'));
const convertedProjects = new Set();
for (const v of new Set(Object.keys(data).filter((p) => p.split('/').length > 2).map((p) => p.split('/').slice(0, 2).join('/')))) {
  const keys = Object.keys(data).filter((p) => p.startsWith(v + '/'));
  const convert = (() => { try { return JSON.parse(data[`${v.split('/')[0]}/_profile.json`] ?? '{}').demo?.convert === true; } catch { return false; } })();
  const res = convert ? adapt(keys.map((k) => ({ path: k.slice(v.length + 1), text: data[k] }))) : { adapter: null };
  if (!res.adapter) { for (const k of keys) if (!k.endsWith('.json')) delete data[k]; continue; }
  for (const k of keys) delete data[k];
  for (const s of res.sources) data[`${v}/${s.origin.replace(/\.(jsonl|md)$/, '.json')}`] = s.text;
  const proj = v.split('/')[0];
  if (!convertedProjects.has(proj)) {
    const file = `${proj}/_profile.json`;
    data[file] = JSON.stringify(mergeProfile(res.profile, JSON.parse(data[file])));
    convertedProjects.add(proj);
  }
  console.log(`${v}: read as ${res.adapter.label}`);
}
let diffable = [...JSON.parse(data['diffable.json'] ?? '[]'), ...(isPublic ? [] : JSON.parse(data['diffable.local.json'] ?? '[]'))];
delete data['diffable.json'];
delete data['diffable.local.json'];
if (isPublic) {
  diffable = diffable.filter((g) => g.every((v) => PUBLIC.includes(v.split('/')[0])));
}

// `_profile.json` at a project root is not a version (see profileOf in index.tsx).
const versionPaths = [...new Set(Object.keys(data).filter((p) => p.split('/').length > 2).map((p) => p.split('/').slice(0, 2).join('/')))];
if (!versionPaths.length) throw new Error('no data at all under data/demo/');
// A diffable entry pointing at a missing folder is the easiest thing to miss: forgetting to sync after a rename only drops a few
// candidates in the UI, without an error. Stop it at build time.
for (const g of diffable) for (const v of g) {
  if (!versionPaths.includes(v)) throw new Error(`diffable.json points to a missing version: ${v}`);
}

/* The library comes from src (demo and library live in one repository; change a line of the library and a reload shows it, no build first). */
const localHost = path.join(root, 'demo/host.local.ts');
const useLocalHost = !isPublic && fs.existsSync(localHost);
const hostPlugin = {
  name: 'local-host',
  setup(b) { b.onResolve({ filter: /^\.\/host$/ }, (a) => (useLocalHost && a.importer.endsWith('index.tsx') ? { path: localHost } : undefined)); },
};
const bundle = await esbuild.build({
  entryPoints: [path.join(root, 'demo/index.tsx')],
  bundle: true, write: false, format: 'iife', jsx: 'automatic',
  minify: true, target: ['es2020'], logLevel: 'info', legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
  alias: { glassbrain: path.join(root, 'src') },
  absWorkingDir: root,
  plugins: [hostPlugin],
});
const js = bundle.outputFiles[0].text;

// Both pages can open directly from disk. Only the reading demo carries Markdown.
const readingCases = ['flask', 'agent-plan', 'how-agents-work'];
const readingData = Object.fromEntries(Object.entries(data).filter(([p]) => readingCases.includes(p.split('/')[0])));
const documents = {};
for (const project of readingCases) {
  const dir = path.join(root, 'data/reading-demo', project);
  const run = file => JSON.parse(fs.readFileSync(path.join(dir, file + '-run.json'), 'utf8'));
  const on = run('graph'), off = run('markdown');
  const graphName = on.file, markdownName = off.file;
  const markdown = fs.readFileSync(path.join(dir, markdownName), 'utf8');
  const paths = versionPaths.filter(v => v.startsWith(project + '/'));
  const { versions, profile, layouts } = load(path.join(root_demo, paths.length === 1 ? paths[0] : project));
  const message = r => r.prompt.replace(/^"([\s\S]*)"$/, '$1');
  const prompt = message(on), markdownPrompt = message(off);
  const mdPrefix = 'In a detailed Markdown document,';
  const task = markdownPrompt.slice(mdPrefix.length + 1);
  const graphPrefix = prompt.slice(0, -(task.length + 1));
  if (!task || markdownPrompt !== mdPrefix + ' ' + task || prompt !== graphPrefix + ' ' + task ||
      !graphPrefix.startsWith('Using `npx glassbrain`') || prompt !== profile?.demo?.prompt?.en) {
    throw new Error(project + ': the demo prompt and the two recorded tasks must match');
  }
  const counts = {};
  for (const v of versions) {
    const config = v.profile ?? profile;
    counts[v.name] = graphStats(parseSources(v.sources, profileFromJson(project, config)), config);
  }
  documents[project] = {
    on: on.reply, off: off.reply, graphName, markdownName, graphPrefix, mdPrefix, task, markdown, ...readingDocument(markdown),
    graphStats: counts, graph: { title: project, versions, profile, layouts, start: { at: versions.length - 1, compare: false } },
  };
}
const viewerJs = (await esbuild.build({
  entryPoints: [path.join(root, 'cli/viewer.tsx')], bundle: true, write: false, format: 'iife',
  jsx: 'automatic', minify: true, target: ['es2020'], legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
})).outputFiles[0].text;
const inline = value => JSON.stringify(value).replace(/</g, '\\u003c');
function page(reader, otherPage) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${reader ? 'Markdown or glassbrain' : 'glassbrain'}</title>
</head><body><div id="root"></div>
<script>
window.__GB_DATA__=${inline(reader ? readingData : data)};
window.__GB_DIFFABLE__=${inline(reader ? [] : diffable)};
window.__GB_READING_CASES__=${inline(readingCases)};
window.__GB_VIEWER_JS__=${reader ? inline(viewerJs) : 'null'};
window.__GB_DOCUMENTS__=${inline(reader ? documents : null)};
window.__GB_OTHER_PAGE__=${inline(otherPage)};
</script>
<script>${js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')}</script>
</body></html>`;
}
function writePages(dir, explorer, reader) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, explorer), page(false, reader));
  fs.writeFileSync(path.join(dir, reader), page(true, explorer));
  console.log(`Wrote ${path.join(dir, explorer)} and ${reader}`);
}
writePages(out, isPublic ? 'public.html' : 'index.html', isPublic ? 'public-compare.html' : 'compare.html');
if (isPublic) writePages(path.join(root, 'site'), 'index.html', 'compare.html');
