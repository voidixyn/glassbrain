// Publish the verified tarball to alpha only. --dry-run performs the same checks without uploading.
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, cpSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.some(arg => arg !== '--dry-run')) throw new Error('Usage: npm run release:alpha -- [--dry-run]');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
if (pkg.name !== 'glassbrain' || !/^\d+\.\d+\.\d+-alpha\.\d+$/.test(pkg.version)) {
  throw new Error('release:alpha requires a glassbrain alpha version');
}
if (lock.version !== pkg.version || lock.packages[''].version !== pkg.version) {
  throw new Error('package.json and package-lock.json versions differ');
}
function run(command, argv, cwd = root) {
  const result = spawnSync(command, argv, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${argv.join(' ')} failed (${result.status ?? result.signal})`);
}
const staging = mkdtempSync(join(tmpdir(), 'glassbrain-alpha-'));
try {
  run('npm', ['run', 'verify']);
  // npm automatically includes every root README, even outside the files whitelist.
  // Stage only public package files so private translated notes cannot enter the tarball.
  const source = join(staging, 'source');
  mkdirSync(source);
  run(process.execPath, ['scripts/readme-links.mjs', 'absolute']);
  for (const file of [...pkg.files, 'package.json']) {
    cpSync(join(root, file), join(source, file), { recursive: true });
  }
  run(process.execPath, ['scripts/readme-links.mjs', 'restore']);
  run('npm', ['pack', '--ignore-scripts', '--pack-destination', staging], source);
  const tarball = join(staging, `${pkg.name}-${pkg.version}.tgz`);
  console.log(`Publishing ${pkg.name}@${pkg.version} to alpha${args.length ? ' (dry run)' : ''}`);
  run('npm', ['publish', tarball, '--tag', 'alpha', '--access', 'public', '--registry', 'https://registry.npmjs.org/', ...args]);
} finally {
  // prepack temporarily rewrites README links; restore even if packing failed.
  run(process.execPath, ['scripts/readme-links.mjs', 'restore']);
  rmSync(staging, { recursive: true, force: true });
}
