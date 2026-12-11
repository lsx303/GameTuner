/**
 * Create the hidden SDK profile used by the desktop app.
 *
 * Layout: runtime/dsh-home/profiles/game-tuner-sdk
 *   - package.json        profile manifest (base + sdk-app + our agent bundle)
 *   - cordis.patch.yml    empty user layer
 *   - node_modules/@game-tuner/dsh-agent  copy of packages/dsh-agent/dist
 *
 * The runtime home stays inside the repo so the app does not touch the user's
 * `~/.dsh` profile; model credentials arrive through the launch environment.
 */
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const runtimeHome = path.join(repoRoot, 'runtime', 'dsh-home');
const profileDir = path.join(runtimeHome, 'profiles', 'game-tuner-sdk');
const source = path.join(repoRoot, 'packages', 'dsh-agent', 'dist');
const target = path.join(profileDir, 'node_modules', '@game-tuner', 'dsh-agent');

await mkdir(profileDir, { recursive: true });
await writeFile(
  path.join(profileDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'dsh-profile-game-tuner-sdk',
      private: true,
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-sdk-app',
            '@game-tuner/dsh-agent',
          ],
        },
      },
    },
    null,
    2,
  )}\n`,
);
await writeFile(path.join(profileDir, 'cordis.patch.yml'), '# user layer for the hidden Game Tuner SDK profile\n[]\n');

await rm(target, { recursive: true, force: true });
await mkdir(path.dirname(target), { recursive: true });
await cp(source, target, { recursive: true });

console.log(`profile ready: ${path.relative(repoRoot, profileDir)}`);
console.log(`DSH_HOME: ${runtimeHome}`);
