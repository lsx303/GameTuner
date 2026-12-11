/**
 * Launch the Game Tuner desktop app.
 *
 * Starts the local app server (panel + chat agent), waits for it, then opens an
 * app-mode Edge window pointing at it. Closing that window shuts the server
 * down. The chat agent runs in-process; no DSH runtime is involved.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const appDir = path.join(repoRoot, 'apps', 'app');
const port = Number(process.env.GAME_TUNER_APP_PORT ?? 47831);
const url = `http://127.0.0.1:${port}`;
const runtimeDir = path.join(repoRoot, 'runtime');

// The launcher itself runs under the Node build named by the shortcut; reuse it
// for the server so the app does not depend on DSH env vars being exported.
const nodeExe = process.execPath;

function findEdge() {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

async function waitForServer(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/api/status`);
      if (response.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

if (!existsSync(path.join(appDir, 'dist', 'index.html'))) {
  console.error('UI 尚未构建：先运行 pnpm --dir apps/app build');
  process.exit(1);
}

await fs.mkdir(runtimeDir, { recursive: true });

// Reuse an already running server instead of starting a second one.
let server = null;
if (!(await waitForServer(1200))) {
  server = spawn(nodeExe, [path.join(appDir, 'server.mjs')], {
    cwd: appDir,
    env: {
      ...process.env,
      GAME_TUNER_APP_PORT: String(port),
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (!(await waitForServer())) {
    console.error('App 服务启动失败。');
    server.kill();
    process.exit(1);
  }
}

const edge = findEdge();
if (!edge) {
  console.error('未找到 Microsoft Edge；请手动打开 ' + url);
  process.exit(1);
}

const window = spawn(
  edge,
  [
    `--app=${url}`,
    '--window-size=1440,940',
    '--window-position=80,60',
    `--user-data-dir=${path.join(runtimeDir, 'edge-profile')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=msEdgeSidebarV2',
  ],
  { stdio: 'ignore', detached: false },
);

window.on('exit', () => {
  if (server) server.kill();
  process.exit(0);
});

console.log(`画质助手已启动：${url}`);
