import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { EngineId } from '../../types.js';

export interface ProjectMarker {
  path: string;
  name: string;
  engineAssociation: string | null;
}

export interface ExecutableMarker {
  path: string;
  name: string;
}

export interface UnrealDetection {
  engine: EngineId;
  engineVersion: string | null;
  project: ProjectMarker | null;
  executables: ExecutableMarker[];
  markers: string[];
  warnings: string[];
}

const SKIP_DIRECTORIES = new Set([
  'content',
  'engine',
  'paks',
  'movies',
  'audio',
  'localization',
  'node_modules',
]);

const EXECUTABLE_EXCLUDE = [
  'crashreportclient',
  'crashreportclienteditor',
  'unrealcefsubprocess',
  'epicwebhelper',
  'eossdk',
  'easyanticheat',
  'beservice',
  'battleye',
];

async function walk(
  root: string,
  maxDepth: number,
  visit: (file: string, depth: number) => Promise<boolean | void>,
  depth = 0,
): Promise<void> {
  if (depth > maxDepth) return;
  let entries: import('node:fs').Dirent[] = [];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name.toLowerCase())) continue;
      if (entry.isSymbolicLink()) continue;
      await walk(full, maxDepth, visit, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;
    const stop = await visit(full, depth);
    if (stop) return;
  }
}

/** Find `.uproject` files; they are the strongest evidence of a UE project. */
export async function findProjects(installDir: string, maxDepth = 3): Promise<ProjectMarker[]> {
  const projects: ProjectMarker[] = [];
  await walk(installDir, maxDepth, async (file) => {
    if (!file.toLowerCase().endsWith('.uproject')) return;
    const name = path.basename(file, path.extname(file));
    let engineAssociation: string | null = null;
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as { EngineAssociation?: string };
      engineAssociation = typeof parsed.EngineAssociation === 'string' ? parsed.EngineAssociation : null;
    } catch {
      engineAssociation = null;
    }
    projects.push({ path: file, name, engineAssociation });
  });
  return projects;
}

/** Find shipping executables under `Binaries/<platform>`. */
export async function findExecutables(
  installDir: string,
  maxDepth = 4,
): Promise<ExecutableMarker[]> {
  const executables: ExecutableMarker[] = [];
  await walk(installDir, maxDepth, async (file) => {
    if (!file.toLowerCase().endsWith('.exe')) return;
    const lower = file.toLowerCase();
    const base = path.basename(lower, '.exe');
    if (EXECUTABLE_EXCLUDE.some((token) => base.includes(token))) return;
    if (!/win64|win32|windows/.test(lower)) return;
    executables.push({ path: file, name: path.basename(file) });
  });
  return executables;
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/** Look for UE artifact markers that survive in a packaged game. */
export async function collectMarkers(installDir: string): Promise<string[]> {
  const markers: string[] = [];
  const checks: Array<[string, string]> = [
    [path.join(installDir, 'Engine'), 'Engine 目录'],
    [path.join(installDir, 'Content', 'Paks'), 'Content/Paks 目录'],
    [path.join(installDir, 'Binaries'), 'Binaries 目录'],
  ];
  for (const [target, label] of checks) {
    if (await exists(target)) markers.push(label);
  }

  // IoStore containers (.ucas/.utoc) are a UE5 signature; bare .pak is common to both.
  const paksDir = path.join(installDir, 'Content', 'Paks');
  try {
    const entries = await fs.readdir(paksDir);
    if (entries.some((entry) => entry.toLowerCase().endsWith('.utoc'))) {
      markers.push('Pak 内包含 IoStore（.utoc）容器');
    } else if (entries.some((entry) => entry.toLowerCase().endsWith('.pak'))) {
      markers.push('Pak 容器（.pak）');
    }
  } catch {
    // No Paks directory.
  }

  return markers;
}

function parseEngineVersion(association: string | null): { engine: EngineId; version: string | null } | null {
  if (!association) return null;
  const match = /^(\d+)\.(\d+)/.exec(association.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const version = `${match[1]}.${match[2]}`;
  if (major === 4) return { engine: 'unreal4', version };
  if (major === 5) return { engine: 'unreal5', version };
  return null;
}

/**
 * Infer the engine from a Windows executable ProductVersion string.
 *
 * Packaged UE games ship without a `.uproject`, but their binaries still carry
 * the engine build string, for example `4.27.2-18319896+++UE4+Release-4.27`
 * or `5.3.2-29314046+++UE5+Release-5.3`.
 */
export function inferEngineFromVersionString(
  productVersion: string | null | undefined,
): { engine: EngineId; version: string } | null {
  if (typeof productVersion !== 'string' || productVersion.trim() === '') return null;
  const text = productVersion.trim();

  const ue = /\+\+\+UE([45])\+Release-(\d+\.\d+)/i.exec(text);
  if (ue) {
    const major = ue[1];
    return { engine: major === '4' ? 'unreal4' : 'unreal5', version: ue[2] as string };
  }

  const plain = /(?:^|[^\d])([45])\.(\d{1,2})(?:\.\d+)?/.exec(text);
  if (plain) {
    const major = plain[1];
    return {
      engine: major === '4' ? 'unreal4' : 'unreal5',
      version: `${plain[1]}.${plain[2]}`,
    };
  }

  return null;
}

/**
 * Decide whether an install directory is a UE4/UE5 game and which version.
 *
 * Evidence, in order: the `.uproject` EngineAssociation (exact version), then
 * IoStore containers (UE5), then a bare `.pak` (UE4-only assumption is *not*
 * made: it is reported as unknown with a warning).
 */
export async function detectUnrealGame(installDir: string): Promise<UnrealDetection> {
  const warnings: string[] = [];
  const [projects, executables, markers] = await Promise.all([
    findProjects(installDir),
    findExecutables(installDir),
    collectMarkers(installDir),
  ]);

  const project = projects[0] ?? null;
  if (projects.length > 1) {
    warnings.push(`安装目录中存在 ${projects.length} 个 .uproject，已采用 ${project?.name ?? '第一个'}。`);
  }
  if (!project) {
    warnings.push('未找到 .uproject，无法从项目文件确认引擎版本。');
  }

  let engine: EngineId = 'unknown';
  let engineVersion: string | null = null;

  const fromAssociation = parseEngineVersion(project?.engineAssociation ?? null);
  if (fromAssociation) {
    engine = fromAssociation.engine;
    engineVersion = fromAssociation.version;
    markers.push(`uproject EngineAssociation=${project?.engineAssociation}`);
  } else if (project?.engineAssociation) {
    warnings.push(
      `EngineAssociation 为 "${project.engineAssociation}"（通常是源码版或启动器 GUID），无法直接得到版本号。`,
    );
  }

  if (engine === 'unknown') {
    if (markers.some((marker) => marker.includes('IoStore'))) {
      engine = 'unreal5';
      markers.push('根据 IoStore 容器推断为 UE5');
    } else if (markers.includes('Pak 容器（.pak）')) {
      warnings.push('只发现传统 .pak 容器，无法区分 UE4 与 UE5，请以游戏数据库为准。');
    }
  }

  if (executables.length === 0) {
    warnings.push('未找到 Win64 可执行文件。');
  }

  return { engine, engineVersion, project, executables, markers, warnings };
}

export interface ConfigRootOptions {
  env?: NodeJS.ProcessEnv;
  /** Extra roots supplied by a verified game database entry. */
  extraRoots?: string[];
}

/**
 * Candidate config directories for a UE game.
 *
 * Every candidate must exist on disk; nothing is fabricated from the game name
 * alone. The list is evidence, and the adapter later re-checks each path.
 */
export async function candidateConfigRoots(
  installDir: string,
  projectName: string,
  options: ConfigRootOptions = {},
): Promise<string[]> {
  const env = options.env ?? process.env;
  const localAppData = env.LOCALAPPDATA;
  const userProfile = env.USERPROFILE;
  const bases = new Set<string>();

  const variants = [
    path.join('Saved', 'Config', 'WindowsNoEditor'),
    path.join('Saved', 'Config', 'Windows'),
    path.join('Saved', 'Config', 'WindowsClient'),
  ];

  for (const variant of variants) {
    bases.add(path.join(installDir, projectName, variant));
    bases.add(path.join(installDir, variant));
    if (localAppData) bases.add(path.join(localAppData, projectName, variant));
    if (userProfile) bases.add(path.join(userProfile, 'Documents', 'My Games', projectName, variant));
  }

  for (const extra of options.extraRoots ?? []) bases.add(extra);

  const existing: string[] = [];
  for (const base of bases) {
    if (await exists(base)) existing.push(path.resolve(base));
  }
  return existing;
}
