/* CLI · reading input
 *
 * An argument can be:
 *   a file           graph.json / memory.jsonl / knowledge-graph.json …
 *   a folder         its json files merge into one graph; all markdown means a notes vault;
 *                    no data at the root, only a few subfolders holding json = several versions (sorted by name)
 *   <git ref>:<path> HEAD~1:graph.json, main:data/kg: take that version from git without checking it out
 *
 * Native commands read glassbrain sources. Only convert imports recognized external formats.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PaletteTarget } from '../src/diagnostics/findings';
import { adapt, detectAdapter } from '../adapters/index';
import { shellArg } from '../src/shell';
import type { InputFile } from '../adapters/common';

export interface Version { name: string; profile?: Record<string, unknown>; fixBase?: string; sources: { origin: string; text: string }[] }
export interface Loaded {
  title: string;
  paletteTarget?: PaletteTarget;
  versions: Version[];
  /** `_profile.json`, else the one the adapter suggests, else null (the library default). */
  profile: Record<string, unknown> | null;
  /** `_layout.json`: version name → coordinates. */
  layouts: Record<string, Record<string, { x: number; y: number }>> | null;
  /** `_profile.json` / `_layout.json` that could not be read: reported by lint, otherwise ignored (the library defaults apply). */
  metaErrors: { file: string; message: string }[];
  /** Files that were found but not read (e.g. a README next to the versions, or files another format's folder does not use). */
  ignored: string[];
  /** The raw files (lint checks each against the schema). */
  raw: { version: string; files: InputFile[] }[];
}

const DATA = /\.(json|jsonl|md)$/i;
const MAX_FILES = 20_000;
/** Directories starting with a dot are always skipped (.git, .obsidian config…), except these two that hold other tools' graphs. */
const DOT_OK = new Set(['.ua', '.understand-anything']);
const SKIP_DIR = new Set(['node_modules', '.git']);

interface Tree { files: InputFile[]; title: string; isDir: boolean; profileFile?: string }

/** A numbered pass inherits its parent's palette. Read candidates from the same source as the graph. */
function withProfile(tree: Tree, dir: string, read: (name: string) => string | undefined): Tree {
  if (tree.files.some(f => f.path === '_profile.json')) return tree;
  const candidates = ['_profile.json'];
  if (/^\d+-/.test(path.basename(dir))) candidates.push('../_profile.json');
  for (const name of candidates) {
    const text = read(name);
    if (text !== undefined) {
      tree.files.push({ path: '_profile.json', text });
      tree.profileFile = name;
      break;
    }
  }
  return tree;
}

export function readSpec(spec: string, cwd = process.cwd()): Tree {
  const abs = path.resolve(cwd, spec);
  if (fs.existsSync(abs)) {
    const title = path.basename(abs);
    const isDir = fs.statSync(abs).isDirectory();
    const files = isDir ? walk(abs) : [{ path: title, text: fs.readFileSync(abs, 'utf8') }];
    const dir = isDir ? abs : path.dirname(abs);
    return withProfile({ files, title, isDir }, dir, name => {
      const file = path.join(dir, name);
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
    });
  }
  const git = gitSpec(spec, cwd);
  if (git) return git;
  let inRepo = true;
  try { execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, stdio: 'ignore' }); } catch { inRepo = false; }
  throw new Error(`No such file, folder or git path: ${spec}${inRepo ? '' : ` (and ${cwd} is not inside a git repository)`}`);
}

const skipDir = (name: string) => name.endsWith('.restructured') || SKIP_DIR.has(name) || (name.startsWith('.') && !DOT_OK.has(name));

function walk(root: string): InputFile[] {
  const out: InputFile[] = [];
  const go = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= MAX_FILES) throw new Error(`More than ${MAX_FILES} data files under ${root} — point at a smaller folder`);
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skipDir(e.name)) continue;
        go(p);
      } else if (DATA.test(e.name)) {
        out.push({ path: path.relative(root, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
      }
    }
  };
  go(root);
  return out;
}

/** Resolve paths from the caller's directory, then read the tree and its profile at one commit. */
function gitSpec(spec: string, cwd: string): Tree | null {
  const m = /^([^:]+):(.*)$/.exec(spec);
  if (!m || /^[a-zA-Z]$/.test(m[1])) return null;            // C:\… is a Windows drive letter, not a ref
  const [, ref, rel0] = m;
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
  let commit: string;
  try { commit = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`).trim(); } catch { return null; }
  const root = git('rev-parse', '--show-toplevel').trimEnd();
  const abs = path.resolve(cwd, rel0);
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) throw new Error(`${abs} is outside the repository`);
  const title = `${path.basename(abs)} @ ${ref}`;
  const object = `${commit}:${rel}`;
  let type: string;
  try { type = git('cat-file', '-t', object).trim(); } catch {
    throw new Error(`${rel || '.'} does not exist at ${ref}`);
  }
  const isDir = type === 'tree';
  const dir = isDir ? rel : path.posix.dirname(rel);
  const read = (name: string) => git('cat-file', 'blob', `${commit}:${path.posix.join(dir, name)}`);
  const names = isDir ? git('ls-tree', '--full-tree', '-rz', '--name-only', object).split('\0')
    .filter(name => DATA.test(name) && !name.split('/').slice(0, -1).some(skipDir)) : [path.basename(rel)];
  if (names.length > MAX_FILES) throw new Error(`More than ${MAX_FILES} data files under ${spec} — point at a smaller folder`);
  const files = names.map(name => ({ path: name, text: read(name) }));
  return withProfile({ files, title, isDir }, isDir ? abs : path.dirname(abs), name => {
    try { return read(name); } catch { return undefined; }
  });
}

const META = new Set(['_profile.json', '_layout.json']);

/** Adapter defaults under an explicit profile: the author's keys win, the palettes merge one level deeper. */
export function mergeProfile(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const pal = (a: unknown, b: unknown) => ({ ...(a && typeof a === 'object' ? a : {}), ...(b && typeof b === 'object' ? b : {}) });
  return {
    ...base, ...over,
    nodePalette: pal(base.nodePalette, over.nodePalette),
    edgePalette: pal(base.edgePalette, over.edgePalette),
    kindLabels: pal(base.kindLabels, over.kindLabels),
  };
}
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Read one argument: detect versions and format. `format` forces an adapter ('native' = no conversion). */
export function load(spec: string, opts: { convert?: boolean; format?: string; cwd?: string } = {}): Loaded {
  const tree = readSpec(spec, opts.cwd);
  const abs = path.resolve(opts.cwd ?? process.cwd(), spec);
  const profileFile = tree.profileFile ?? '_profile.json';
  const metaErrors: Loaded['metaErrors'] = [];
  const meta = (name: string) => {
    const f = tree.files.find((x) => x.path === name);
    if (!f) return null;
    try {
      const value = JSON.parse(f.text);
      if (path.basename(name) === '_profile.json' && (!value || typeof value !== 'object' || Array.isArray(value))) {
        metaErrors.push({ file: name === '_profile.json' ? profileFile : name, message: 'expected a profile object' });
        return null;
      }
      return value;
    } catch (e) { metaErrors.push({ file: name === '_profile.json' ? profileFile : name, message: `not JSON: ${(e as Error).message}` }); return null; }
  };
  /** A page export is one file: `{ profile, nodes, edges }`. The profile travels with the graph. */
  const bundled = (): Record<string, unknown> | null => {
    if (tree.isDir) return null;
    try {
      const d = JSON.parse(tree.files[0].text);
      return d && typeof d === 'object' && d.profile && typeof d.profile === 'object' ? d.profile as Record<string, unknown> : null;
    } catch { return null; }
  };
  const embedded = bundled();
  const explicit = embedded ?? meta('_profile.json');
  const data = tree.files.filter((f) => !META.has(path.posix.basename(f.path)));
  const isJson = (f: InputFile) => /\.json$/i.test(f.path);
  const dirs = [...new Set(data.filter((f) => f.path.includes('/')).map((f) => f.path.split('/')[0]))].sort(natural);
  /* Versions: no json at the root, and two or more subfolders that **each** hold json. Other files (a README next to the
   * versions or inside one) do not decide anything; they are listed as ignored. A markdown vault's subfolders hold notes,
   * not json, so they are categories, not versions. */
  const isPass = (d: string) => data.some(f => f.path.startsWith(d + '/') && isJson(f));
  const allPasses = tree.isDir && (!opts.format || opts.format === 'native') && dirs.length >= 2 && !dirs.some(d => DOT_OK.has(d))
    && !data.some(f => !f.path.includes('/') && isJson(f)) && dirs.every(isPass);
  // A fix written beside a single source file is also a pass when opening
  // its directory. Keep those snapshots separate from the source fragments.
  const fixedDirs = dirs.filter(d => /-fix(?:-\d+)?$/.test(d) &&
    tree.files.some(f => f.path === d + '/_profile.json') && data.some(f => f.path === d + '/graph.json'));
  const passDirs = allPasses ? dirs : fixedDirs;
  const sourceFiles = data.filter(f => !passDirs.includes(f.path.split('/')[0]));
  const groups = [
    ...(!passDirs.length || (!allPasses && sourceFiles.length > 0) ? [{name:tree.title, files:sourceFiles, pass:false}] : []),
    ...passDirs.map(d => ({name:d, pass:true, files:data.filter(f => f.path.startsWith(d+'/') && isJson(f))
      .map(f => ({...f,path:f.path.slice(d.length+1)}))})),
  ];
  const ignored: string[] = allPasses ? data.filter(f => !isJson(f)).map(f => f.path) : [];
  let suggested: Record<string, unknown> | null = null;
  const versions = groups.map((g) => {
    if (!opts.convert) {
      const adapter = detectAdapter(g.files);
      if (adapter) throw new Error(`Detected ${adapter.label}. Import it first: glassbrain convert ${shellArg(spec)}`);
    }
    const r = adapt(g.files, opts.convert ? opts.format : 'native');
    suggested ??= r.profile;
    ignored.push(...r.skipped.map((p) => (g.pass ? `${g.name}/${p}` : p)));
    const local = g.pass ? meta(g.name + '/_profile.json') : null;
    const parent = path.basename(path.dirname(abs));
    const fixBase = !tree.isDir && /^\d+-/.test(parent) ? parent : g.name;
    return { name: g.name, fixBase, ...(local && {profile:local}), sources: r.sources };
  });
  return {
    title: tree.title,
    paletteTarget: embedded ? { file: tree.files[0].path, field: 'profile.nodePalette' } : { file: profileFile, field: 'nodePalette' },
    versions,
    // A `_profile.json` that only carries demo metadata used to *replace* the adapter's profile, taking its palette
    // with it: a converted graph then drew every kind as skeleton. Explicit keys win; the adapter fills the rest.
    profile: explicit && suggested ? mergeProfile(suggested, explicit) : explicit ?? suggested,
    layouts: meta('_layout.json'),
    metaErrors,
    ignored,
    raw: groups.map((g) => ({ version: g.name, files: g.files })),
  };
}
