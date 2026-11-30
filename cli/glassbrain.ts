/* npx glassbrain: open, compare and lint a knowledge graph
 *
 * View prints the HTML path. Diff and lint print reports. View and diff launch a browser with --open.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { kindTable, toPhysical } from '../src/profile';
import { pageHtml } from './html';
import { load, type Loaded, type Version } from './load';
import { diff, diffText, ignoreOf, modelOf, profileOf, lint } from './model';
import { structureOf } from '../src/diagnostics/shape';
import type { Finding } from '../src/diagnostics/findings';
import { shellArg } from '../src/shell';
import { lintText } from '../src/prompts/lint';
import { tree } from '../src/diagnostics/tree';
import { treeText } from '../src/prompts/tree';
import { planNodesOf, restructure, graphOf, planText } from './restructure';
import { multipleRoots, physicalEdges, rootError } from '../src/tree';
import { planFix, nextFixPass } from './fix';
import { fixText, repairText } from '../src/prompts/fix';
import type { Payload } from './viewer';

import { helpText } from '../src/prompts/help';

interface Args { cmd: string; pos: string[]; flags: Record<string, string | boolean> }
const VALUED = new Set(['out', 'format', 'ignore', 'depth', 'path', 'group']);
const SWITCHES = new Set(['open', 'json', 'all', 'exit-code', 'strict', 'help', 'version', 'orphans', 'dry-run']);
const COMMANDS = ['view', 'diff', 'lint', 'convert', 'tree', 'fix', 'restructure'];
const ALIASES: Record<string, string> = { validate: 'lint', 're-structure': 'restructure' };

/** A typo in a flag must not pass silently (`--exit-cod` in CI would always be green): unknown flags exit 2.
 *  `--open` / `--no-open`: the last one wins. */
function parseArgs(argv: string[]): Args {
  const pos: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') flags.help = true;
    else if (a === '-v') flags.version = true;
    else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = eq < 0 ? a.slice(2) : a.slice(2, eq);
      const v = eq < 0 ? undefined : a.slice(eq + 1);
      if (k === 'no-open' && v === undefined) flags.open = false;
      else if (VALUED.has(k)) {
        if (k === 'group' && flags.group !== undefined) fail('Choose one --group per pass.');
        if (v !== undefined) flags[k] = v;
        else { if (i + 1 >= argv.length) fail(`--${k} needs a value`); flags[k] = argv[++i]; }
      } else if (SWITCHES.has(k) && v === undefined) flags[k] = true;
      else fail(`unknown option ${a} (see glassbrain --help)`);
    } else if (a.startsWith('-') && a !== '-') fail(`unknown option ${a} (see glassbrain --help)`);
    else pos.push(a);
  }
  const name = Object.hasOwn(ALIASES, pos[0]) ? ALIASES[pos[0]] : pos[0];
  const cmd = COMMANDS.includes(name) ? (pos.shift(), name) : 'view';
  // `glassbrain frobnicate kg`: a word that is neither a command nor an existing path is a mistyped command.
  if (cmd === 'view' && pos.length > 1 && !fs.existsSync(pos[0]) && /^[a-z]+$/.test(pos[0])) fail(`unknown command ${pos[0]} (commands: ${COMMANDS.join(', ')})`);
  if (flags.group !== undefined && cmd !== 'restructure') fail('--group is only supported by the legacy restructure command');
  if (flags['dry-run'] && cmd !== 'fix' && cmd !== 'restructure') fail('--dry-run is only supported by fix and restructure');
  if (flags.format !== undefined && cmd !== 'convert') fail('--format is a convert option; import external data with glassbrain convert <path> <out-dir>');
  if (flags.out !== undefined && cmd === 'convert') fail('convert takes an output directory: glassbrain convert <path> <out-dir>');
  return { cmd, pos, flags };
}

function fail(msg: string, code = 2): never {
  process.stderr.write(`glassbrain: ${msg}\n`);
  process.exit(code);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const help = () => helpText(path.join(here, '../../schema/graph.schema.json'), path.join(here, '../../schema/profile.schema.json'), path.join(here, '../../docs/guides/README.md'));
const viewerJs = () => {
  const p = path.join(here, 'viewer.js');
  if (!fs.existsSync(p)) fail(`viewer bundle missing at ${p} (run npm run build)`, 3);
  return fs.readFileSync(p, 'utf8');
};

function writePage(payload: Payload, out: string | undefined): string {
  const html = pageHtml(payload, viewerJs());
  const file = out
    ? path.resolve(out)
    : path.join(os.tmpdir(), `glassbrain-${slug(payload.title)}-${crypto.createHash('sha1').update(html).digest('hex').slice(0, 8)}.html`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // The page carries the whole graph: in the shared temp folder only this user may read it.
  fs.writeFileSync(file, html, out ? undefined : { mode: 0o600 });
  return file;
}
/** `1 edge`, `2 edges`. */
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const tally = (found: Finding[]) => ({
  error: found.filter((f) => f.level === 'error').length,
  warn: found.filter((f) => f.level === 'warn').length,
  info: found.filter((f) => f.level === 'info').length,
});
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'graph';

function openFile(file: string) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [file]]
    // Not `cmd /c start`: cmd re-parses the path, and a folder named "Tom & Jerry" would run part of it as a command.
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', file]]
    : ['xdg-open', [file]];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* cannot open; fine, the path is already printed */ }
}

const nodesOf = (l: Loaded) => {
  const profile = profileOf(l);
  return l.versions.map((v) => modelOf(v, profile));
};

/** What was found but not used, on stderr: it never mixes into output a program reads. */
function notes(l: Loaded, models: ReturnType<typeof nodesOf>) {
  for (const e of l.metaErrors) process.stderr.write(`note: ${e.file} ignored: ${e.message}\n`);
  if (l.ignored.length) process.stderr.write(`note: not read: ${l.ignored.slice(0, 5).join(', ')}${l.ignored.length > 5 ? ` and ${l.ignored.length - 5} more` : ''}\n`);
  models.forEach((m, i) => {
    for (const e of m.errors) process.stderr.write(`error: ${l.versions.length > 1 ? `${l.versions[i].name}/` : ''}${e.origin}: ${e.message}\n`);
  });
}
/** `kg: 2 versions, latest 3 nodes, 1 edge`. */
const summaryOf = (l: Loaded, m: ReturnType<typeof nodesOf>[number]) =>
  `${l.title}: ${l.versions.length > 1 ? `${l.versions.length} versions, latest ` : ''}${count(m.nodes.length, 'node')}, ${count(m.edges.length, 'edge')}`;

const findingsAt = (l: Loaded, input: string, selected?: Version) => lint(l,selected).map(f => ({...f, ...(f.fix ? {fix:f.fix.replaceAll('<path>', () => shellArg(input))} : {})}));

function view(a: Args) {
  if (a.pos.length !== 1) fail('view needs exactly one <path>');
  renderView(a.pos[0], a.flags);
}

function renderView(input: string, flags: Args['flags']) {
  const l = load(input);
  notes(l, []);
  // The last step of every workflow is the page, so the page is only written for a graph that passes.
  const found = findingsAt(l, input);
  const n = tally(found);
  // --strict turns the warnings into the same wall: the graph is legal, but the author asked not to ship it.
  if (n.error || (flags.strict && n.warn)) {
    console.error(summaryOf(l, modelOf(l.versions[l.versions.length - 1], profileOf(l))));
    process.stderr.write(lintText(found, l.versions.length));
    console.error(`\n${count(n.error, 'error')} · ${count(n.warn, 'warning')} — page not written. Fix them, then lint again.`);
    process.exitCode = 1;
    return;
  }
  // Opens on the latest version (what the numbers below describe); ‹ steps back through the history.
  const latest = l.versions[l.versions.length-1];
  const file = writePage({ lint: { firstFixPass:fixLocation(input,l,latest).pass, input: input, findings: found, paletteTarget: l.paletteTarget }, title: l.title, profile: l.profile, versions: l.versions, layouts: l.layouts, start: { at: l.versions.length - 1, compare: false } }, flags.out as string | undefined);
  console.log(file);
  if (n.warn) {
    process.stderr.write(lintText(found, l.versions.length));
    console.error(`${count(n.warn, 'warning')} (not blocking; \`glassbrain lint\` has the details)`);
  }
  if (flags.open === true) openFile(file);
}

/** The two sides of diff: `<old> <new>`, `<ref> <path>`, `<path>` (= HEAD). */
function sides(pos: string[]): [string, string] {
  if (pos.length === 1) return [`HEAD:${pos[0]}`, pos[0]];
  if (pos.length !== 2) fail('diff needs <old> <new>, <git-ref> <path>, or <path>');
  const [x, y] = pos;
  if (!fs.existsSync(x) && !x.includes(':') && fs.existsSync(y)) return [`${x}:${y}`, y];
  return [x, y];
}

function runDiff(a: Args) {
  const [oldSpec, newSpec] = sides(a.pos);
  const before = load(oldSpec);
  const after = load(newSpec);
  const profileJson = after.versions.at(-1)?.profile ?? after.profile ?? before.versions.at(-1)?.profile ?? before.profile;
  const profile = profileOf(after);
  const pick = (l: Loaded) => l.versions[l.versions.length - 1];
  const vb = pick(before); const va = pick(after);
  const labels = { before: before.versions.length > 1 ? `${before.title}/${vb.name}` : before.title, after: after.versions.length > 1 ? `${after.title}/${va.name}` : after.title };
  if (labels.before === labels.after) { labels.before += ' (old)'; labels.after += ' (new)'; }
  const mb = modelOf(vb, profile); const ma = modelOf(va, profile);
  notes(before, []); notes(after, []);
  if (mb.errors.length || ma.errors.length || mb.duplicateIds?.length || ma.duplicateIds?.length) fail('repair input conflicts before diff', 1);
  const ignore = ignoreOf(profileJson, typeof a.flags.ignore === 'string' ? a.flags.ignore.split(',').map((s) => s.trim()).filter(Boolean) : []);
  const { summary } = diff(mb, ma, labels, ignore);
  const labelOf = (id: string) => ma.index.get(id)?.label ?? mb.index.get(id)?.label ?? id;
  const changed = summary.changes.length + summary.edgeChanges.length > 0;

  const wantOpen = a.flags.open === true;
  let file: string | null = null;
  if (wantOpen || a.flags.out) {
    for (const model of [mb, ma]) {
      const roots = multipleRoots(model.nodes);
      if (roots.length) fail(rootError(roots), 1);
    }
    const versionInput = (spec: string, loaded: Loaded) => loaded.versions.length > 1
      ? spec.replace(/\/$/, '') + '/' + pick(loaded).name : spec;
    file = writePage({
      title: `${labels.before} → ${labels.after}`, profile: profileJson || ignore.length ? { ...profileJson, diffIgnore: ignore } : null,
      versions: [
        { name: labels.before, input: versionInput(oldSpec, before), profile:vb.profile ?? before.profile, sources: vb.sources },
        { name: labels.after, input: versionInput(newSpec, after), profile:va.profile ?? after.profile, sources: va.sources },
      ],
      layouts: null, start: { at: 1, compare: true },
    }, a.flags.out as string | undefined);
  }
  if (a.flags.json) console.log(JSON.stringify({ ...summary, ...(file ? { page: file } : {}) }, null, 1));
  else {
    console.log(diffText(summary, labelOf, a.flags.all ? Infinity : 20));
    if (file) console.log(`\n${file}`);
  }
  if (file && wantOpen) openFile(file);
  if (a.flags['exit-code'] && changed) process.exitCode = 1;
}

function runLint(a: Args) {
  if (a.pos.length !== 1) fail('lint needs exactly one <path>');
  const l = load(a.pos[0]);
  const found = findingsAt(l, a.pos[0]);
  const n = tally(found);
  const failing = n.error > 0 || (a.flags.strict && n.warn > 0);
  if (a.flags.json) {
    const models = nodesOf(l);
    const latest = models[models.length - 1];
    console.log(JSON.stringify({
      format: 'native',
      ignored: l.ignored,
      versions: l.versions.map((v, i) => ({ name: v.name, nodes: models[i].nodes.length, edges: models[i].edges.length })),
      errors: n.error,
      warnings: n.warn,
      infos: n.info,
      structure: structureOf(latest),
      issues: found,
    }, null, 1));
  } else {
    process.stdout.write(lintText(found, l.versions.length));
    if (l.ignored.length) process.stderr.write(`note: not read: ${l.ignored.slice(0, 5).join(', ')}${l.ignored.length > 5 ? ` and ${l.ignored.length - 5} more` : ''}\n`);
  }
  if (failing) process.exitCode = 1;
}

function runTree(a: Args) {
  if (a.pos.length !== 1) fail('tree needs exactly one <path>');
  const depth = a.flags.depth === undefined ? 3 : Number(a.flags.depth);
  if (!Number.isInteger(depth) || depth < 1) fail('--depth needs a positive integer');
  const l = load(a.pos[0]);
  const models = nodesOf(l);
  const latest = models[models.length - 1];
  notes(l, models.slice(0, -1));
  if (latest.errors.length) fail(latest.errors.map(e => `${e.origin}: ${e.message}`).join('\n'), 1);
  const version = l.versions[l.versions.length - 1].name;
  const result = tree(latest, {
    title: l.versions.length > 1 ? `${l.title}/${version}` : l.title,
    depth,
    path: typeof a.flags.path === 'string' ? a.flags.path : undefined,
    orphans: a.flags.orphans === true,
  });
  if (a.flags.json) {
    console.log(JSON.stringify({ title: l.title, ...structureOf(latest), kinds: result.kinds, entries: result.entries, more: result.more }, null, 1));
  } else {
    console.log(treeText(result));
  }
}

function fixLocation(input: string, loaded: Loaded, base: Version) {
  const local = fs.existsSync(input);
  const abs = path.resolve(local ? input : input.slice(input.indexOf(':') + 1));
  const numberedFile = local && loaded.versions.length === 1 && base.fixBase !== base.name;
  const parent = loaded.versions.length > 1 ? abs : numberedFile ? path.dirname(path.dirname(abs)) : path.dirname(abs);
  const dir = fs.existsSync(parent) ? parent : process.cwd();
  const stem = !local && loaded.versions.length === 1 ? path.basename(abs) : base.fixBase ?? base.name;
  return { dir, pass:nextFixPass(stem,fs.readdirSync(dir)) };
}

function writePass(folder: string, graph: unknown, profile: unknown): string {
  if (fs.existsSync(folder)) throw new Error(`output already exists: ${folder}; choose a fresh pass directory`);
  const staging = fs.mkdtempSync(path.join(path.dirname(folder), '.glassbrain-pass-'));
  try {
    fs.writeFileSync(path.join(staging, '_profile.json'), JSON.stringify(profile, null, 1) + '\n');
    fs.writeFileSync(path.join(staging, 'graph.json'), JSON.stringify(graph, null, 1) + '\n');
    fs.renameSync(staging, folder);
    return path.join(folder, 'graph.json');
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function runFix(a: Args) {
  if (a.pos.length !== 1) fail('fix needs exactly one <path>');
  const input = a.pos[0];
  const loaded = load(input);
  const base = loaded.versions.at(-1)!;
  const found = findingsAt(loaded,input,base);
  const plan = planFix(modelOf(base,profileOf(loaded)), base.profile ?? loaded.profile, base.name, found, base.sources);
  const location = fixLocation(input,loaded,base);
  const {dir} = location;
  const pass = location.pass;
  let output: string | undefined;
  if (!a.flags['dry-run'] && plan.changed && plan.graph) {
    output = writePass(path.join(dir, pass), plan.graph, plan.profile);
  }
  if (a.flags.json) console.log(JSON.stringify({pass, repairs:repairText(plan.actions), remaining:plan.remaining, changed:plan.changed, output},null,1));
  else {
    process.stdout.write(fixText(plan,pass,!!output));
    if (output) {
      const source = loaded.versions.length > 1 ? path.join(input,base.name) : input;
      console.log('wrote ' + output + '\nglassbrain diff ' + shellArg(source) + ' ' + shellArg(output));
    }
  }
  if (!plan.graph || plan.remaining.some(f => f.level !== 'info')) process.exitCode = 1;
}

function runRestructure(a: Args) {
  if (a.pos.length !== 1) fail('restructure needs exactly one <path>');
  const l = load(a.pos[0]);
  const blockers = lint(l).filter(f => ['duplicate-id','dangling-edge','field-conflict','children-conflict'].includes(f.code));
  if (blockers.length) fail(`Repair these before restructuring:\n${lintText(blockers).trimEnd()}`, 1);
  const models = nodesOf(l);
  const latest = models[models.length - 1];
  notes(l, models.slice(0, -1));
  if (latest.errors.length) fail(latest.errors.map(e => `${e.origin}: ${e.message}`).join('\n'), 1);
  const nodes = planNodesOf(latest);
  const records = physicalEdges(latest.edges);
  const edges = records.map((e) => ({
    source: String(e.source), target: String(e.target),
    ...(typeof e.kind === 'string' ? { kind: e.kind } : {}),
    ...(typeof e.label === 'string' ? { label: e.label } : {}),
    ...(typeof e.weight === 'number' ? { weight: e.weight } : {}),
    data: e as Record<string, unknown>,
  }));
  // The invented root is named after the graph, not "Overview": a single file's own `name` field if it has one,
  // else the file or folder it came from (without the extension).
  const ownName = (() => {
    if (l.raw.length !== 1 || l.raw[0].files.length !== 1) return null;
    try {
      const d = JSON.parse(l.raw[0].files[0].text) as { name?: unknown; title?: unknown };
      const n = typeof d.name === 'string' ? d.name : typeof d.title === 'string' ? d.title : null;
      return n?.trim() || null;
    } catch { return null; }
  })();
  const absIn = path.resolve(a.pos[0]);
  const isDir = fs.existsSync(absIn) && fs.statSync(absIn).isDirectory();
  const base = l.title.replace(/\.json$/i, '').split('/').pop() || 'Overview';
  // `graph.json` says nothing; the folder it sits in usually does.
  const fallback = !isDir && /^(graph|data|index|nodes|kg)$/i.test(base) ? path.basename(path.dirname(absIn)) : base;
  const plan = restructure(nodes, edges, { title: ownName ?? fallback, group: typeof a.flags.group === 'string' ? a.flags.group.split(',') : undefined });
  if (a.flags.json) {
    console.log(JSON.stringify({ before: plan.before, beforeFlat: plan.beforeFlat, after: plan.after, moves: plan.moves, wraps: plan.wraps, created: plan.created, removed: plan.removed, ladder: plan.ladder, suggestions: plan.suggestions, orders: plan.orders, note: plan.note }, null, 1));
    if (a.flags['dry-run']) return;
  } else {
    console.log(planText(plan, l.title, shellArg(a.pos[0])));
    if (a.flags['dry-run']) {
      console.log('\n(dry run: nothing written. Drop --dry-run to write a new pass.)');
      return;
    }
  }

  // What goes in the file: every plan node, including the containers the plan invented. `data` is the original record for
  // the ones that existed; the invented ones only have id/label/kind. children carries the ordered structure.
  const graph = graphOf(plan, l.title, records);
  const abs = path.resolve(a.pos[0]);
  const dir = fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? abs : path.dirname(abs);
  const passes = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => /^(\d+)-/.exec(e.name)?.[1]).filter(Boolean).map(Number) : [];
  // The output is a whole graph, so it needs its own colours: the containers it invented (`folder`, `file`,
  // `overview`) are kinds the old profile never had, and a missing node colour triggers a warning.
  const palette = kindTable<string>();
  const known = kindTable({ folder: '#94a3b8', file: '#64748b', overview: '#a855f7', group: '#a855f7' });
  const wheel = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4'];
  let wi = 0;
  // Every kind in the output, not only the invented ones: a graph that was missing colours must not stay that way.
  for (const k of new Set(plan.nodes.map((n) => n.kind))) {
    if (k) palette[k] = known[k] ?? wheel[wi++ % wheel.length];
  }
  const srcProfile = (l.profile ?? {}) as Record<string, any>;
  const outProfile = {
    ...srcProfile,
    nodePalette: { ...palette, ...(srcProfile.nodePalette ?? {}) },
  };
  const passDir = l.versions.length > 1 || passes.length
    ? path.join(dir, `${(passes.length ? Math.max(...passes) : 0) + 1}-restructured`)
    : path.join(dir, `${path.basename(abs, '.json') || 'graph'}.restructured`);
  fs.mkdirSync(dir, { recursive: true });
  const file = writePass(passDir, graph, outProfile);
  if (!a.flags.json) {
    console.log(`\nwrote ${file}`);
    console.log(`next: glassbrain diff ${a.pos[0]} ${file}`);
  }
}

function runConvert(a: Args) {
  if (a.pos.length < 1 || a.pos.length > 2) fail('convert needs <path> [out-dir]');
  const l = load(a.pos[0], { convert: true, format: a.flags.format as string | undefined });
  if (l.metaErrors.length) fail(l.metaErrors.map(e => `${e.file}: ${e.message}`).join('\n'), 1);
  notes(l, []);
  const models = nodesOf(l);
  const graphs = l.versions.map((v, i) => {
    const profile = v.profile ?? l.profile;
    return { name: v.name, profile: profile ?? {}, ...toPhysical(models[i]) };
  });

  const dest = a.pos[1] && path.resolve(a.pos[1]);
  if (dest && fs.existsSync(dest) && (!fs.statSync(dest).isDirectory() || fs.readdirSync(dest).length)) {
    fail(`output already exists: ${dest}; choose an empty or new output directory`);
  }
  const parent = dest ? path.dirname(dest) : os.tmpdir();
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, '.glassbrain-import-'));
  const write = (dir: string, name: string, value: unknown) => {
    fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, name === '_layout.json' ? undefined : 1) + '\n');
  };
  try {
    const rootProfile = graphs.length === 1 ? l.versions[0].profile ?? l.profile : l.profile;
    if (rootProfile) write(staging, '_profile.json', rootProfile);
    if (l.layouts) write(staging, '_layout.json', l.layouts);
    for (const [i, graph] of graphs.entries()) {
      if (graphs.length > 1 && path.basename(graph.name) !== graph.name) throw new Error(`Invalid pass directory name: ${graph.name}`);
      const dir = graphs.length > 1 ? path.join(staging, graph.name) : staging;
      fs.mkdirSync(dir, { recursive: true });
      write(dir, 'graph.json', graph);
      if (graphs.length > 1 && l.versions[i].profile) write(dir, '_profile.json', graph.profile);
    }
    if (dest) {
      // Windows cannot rename a directory over an empty one. rmdir refuses nonempty targets.
      if (process.platform === 'win32' && fs.existsSync(dest)) fs.rmdirSync(dest);
      fs.renameSync(staging, dest);
    }
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  const output = dest || staging;
  // Render the actual native files. Reopening this directory must give the same report and page.
  console.error(`Native JSON: ${output}`);
  renderView(output, { ...a.flags, out: path.join(output, 'index.html') });
}

const a = parseArgs(process.argv.slice(2));
if (a.flags.version) {
  const pkg = JSON.parse(fs.readFileSync(path.join(here, '../../package.json'), 'utf8'));
  console.log(pkg.version);
} else if (a.flags.help) {
  process.stdout.write(help());
} else if (a.cmd === 'view' && !a.pos.length) {
  // `glassbrain view --out x` used to print the help and exit 0: it reads like success and writes nothing.
  if (process.argv.slice(2).includes('view')) fail('view needs exactly one <path>');
  process.stdout.write(help());
} else {
  try {
    ({ view, diff: runDiff, lint: runLint, convert: runConvert, tree: runTree, fix: runFix, restructure: runRestructure } as Record<string, (a: Args) => void>)[a.cmd](a);
  } catch (e) {
    fail((e as Error).message, 2);
  }
}
