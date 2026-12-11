/**
 * Build @game-tuner/dsh-agent into one self-contained ESM file.
 *
 * The profile copies the built package into its node_modules, so bundling core
 * and the tool definitions avoids any runtime resolution from a foreign
 * directory.
 */
import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const pkgDir = path.join(repoRoot, 'packages', 'dsh-agent');
const dist = path.join(pkgDir, 'dist');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

await build({
  entryPoints: [path.join(pkgDir, 'src', 'index.js')],
  outfile: path.join(dist, 'index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  logLevel: 'warning',
});

// The built package carries its own manifest, patch and knowledge.
const manifest = JSON.parse(await readFile(path.join(pkgDir, 'package.json'), 'utf8'));
delete manifest.scripts;
delete manifest.devDependencies;
delete manifest.dependencies;
manifest.main = './index.js';
manifest.exports = { '.': './index.js', './package.json': './package.json' };
manifest.dsh = { bundle: { patch: './cordis.patch.yml' } };
await writeFile(path.join(dist, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
await cp(path.join(pkgDir, 'cordis.patch.yml'), path.join(dist, 'cordis.patch.yml'));
await cp(path.join(repoRoot, 'knowledge', 'games'), path.join(dist, 'knowledge'), {
  recursive: true,
});
// Drop the template entry so the packaged knowledge only contains real entries.
await rm(path.join(dist, 'knowledge', 'example-ue5-game.json'), { force: true });

console.log(`built ${path.relative(repoRoot, path.join(dist, 'index.js'))}`);
