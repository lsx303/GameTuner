import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import type {
  ConfigPathCandidate,
  ConfigPathSource,
  GameInstallation,
} from '../types.js';
import { decodeIniBuffer } from '../ini/encoding.js';
import { listKeys, parseIniText } from '../ini/parser.js';
import { isPathInsideAny } from '../security/path-guard.js';
import { UE_QUALITY_SECTION } from '../adapters/unreal/settings-catalog.js';

export interface RawPathCandidate {
  path: string;
  root: string;
  template: string | null;
  source: ConfigPathSource;
  origin: string;
}

export interface DiscoveryRoots {
  roots: string[];
  /** Root that contains the game's own project directory, when known. */
  projectRoots: string[];
}

const SKIP_DIRS = new Set([
  'node_modules',
  'engine',
  'content',
  'paks',
  'movies',
  'audio',
  'localization',
  'binaries',
  'plugins',
]);

function lower(value: string): string {
  return value.toLowerCase();
}

/** Directories discovery may read from. Never the whole disk, never all of LOCALAPPDATA. */
export function discoveryRootsFor(
  game: GameInstallation,
  env: NodeJS.ProcessEnv = process.env,
): DiscoveryRoots {
  const roots = new Set<string>();
  const projectRoots = new Set<string>();

  roots.add(path.resolve(game.installDir));
  const localAppData = env.LOCALAPPDATA;
  const userProfile = env.USERPROFILE;
  const myGames = userProfile ? path.resolve(userProfile, 'Documents', 'My Games') : null;
  if (myGames) roots.add(myGames);

  if (game.projectName) {
    if (localAppData) projectRoots.add(path.resolve(localAppData, game.projectName));
    if (myGames) projectRoots.add(path.resolve(myGames, game.projectName));
    projectRoots.add(path.resolve(game.installDir, game.projectName));
    for (const root of projectRoots) roots.add(root);
  }
  for (const configRoot of game.configRoots) roots.add(path.resolve(configRoot));

  return { roots: [...roots], projectRoots: [...projectRoots] };
}

async function readdirSafe(dir: string): Promise<Dirent[]> {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * Collect candidate INI files from the known roots.
 *
 * Only `Saved/Config`-style directories and the game's own config roots are
 * visited; the walk is depth-limited and never follows symbolic links.
 */
export async function probeLocalCandidates(
  game: GameInstallation,
  roots: DiscoveryRoots,
): Promise<RawPathCandidate[]> {
  const found = new Map<string, RawPathCandidate>();

  const add = (filePath: string, root: string, origin: string): void => {
    const key = lower(path.resolve(filePath));
    if (found.has(key)) return;
    if (!lower(filePath).endsWith('.ini')) return;
    found.set(key, {
      path: path.resolve(filePath),
      root: path.resolve(root),
      template: null,
      source: 'local-probe',
      origin,
    });
  };

  const listIniFiles = async (dir: string, root: string, origin: string): Promise<void> => {
    for (const entry of await readdirSafe(dir)) {
      if (!entry.isFile()) continue;
      if (!lower(entry.name).endsWith('.ini')) continue;
      add(path.join(dir, entry.name), root, origin);
    }
  };

  // 1. Config roots already confirmed for this installation.
  for (const configRoot of game.configRoots) {
    await listIniFiles(configRoot, configRoot, '已确认的配置根目录');
  }

  // 2. `<root>/Saved/Config/<platform>` under every discovery root.
  const walk = async (dir: string, depth: number, root: string): Promise<void> => {
    if (depth > 4) return;
    for (const entry of await readdirSafe(dir)) {
      if (!entry.isDirectory()) continue;
      if (entry.isSymbolicLink()) continue;
      if (SKIP_DIRS.has(lower(entry.name))) continue;
      const full = path.join(dir, entry.name);
      if (lower(entry.name) === 'config' && lower(path.basename(dir)) === 'saved') {
        for (const platform of await readdirSafe(full)) {
          if (!platform.isDirectory()) continue;
          await listIniFiles(path.join(full, platform.name), root, '标准 Saved/Config 布局');
        }
        await listIniFiles(full, root, '标准 Saved/Config 布局');
        continue;
      }
      await walk(full, depth + 1, root);
    }
  };

  for (const root of roots.roots) {
    await walk(root, 0, root);
  }

  // 3. Project-named roots, even when the standard layout is missing.
  for (const projectRoot of roots.projectRoots) {
    for (const entry of await readdirSafe(projectRoot)) {
      if (!entry.isDirectory()) continue;
      const full = path.join(projectRoot, entry.name);
      if (lower(entry.name) === 'saved') {
        for (const child of await readdirSafe(full)) {
          if (!child.isDirectory()) continue;
          await listIniFiles(path.join(full, child.name), projectRoot, '项目目录内的配置');
        }
      }
    }
  }

  return [...found.values()];
}

export interface VerifyOptions {
  roots: DiscoveryRoots;
  now?: Date;
  /** Keys from the matched whitelist, used as an extra relevance signal. */
  knownKeys?: string[];
  runId?: string | null;
}

export interface VerifyResult {
  candidate: ConfigPathCandidate;
  sections: string[];
  keyCount: number;
}

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const FRESH_DAYS = 7;
const RECENT_DAYS = 30;

function daysSince(timeMs: number, now: Date): number {
  return (now.getTime() - timeMs) / 86_400_000;
}

/**
 * Verify one candidate path and score it 0-100.
 *
 * Nothing here trusts the path itself: existence, decoding, INI structure,
 * identity relevance, freshness and layout all contribute, and a file outside
 * the discovery roots is rejected outright.
 */
export async function verifyConfigCandidate(
  raw: RawPathCandidate,
  game: GameInstallation,
  options: VerifyOptions,
): Promise<VerifyResult | null> {
  const now = options.now ?? new Date();
  const resolved = path.resolve(raw.path);

  if (!isPathInsideAny(resolved, options.roots.roots)) return null;

  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  if (stat.size <= 0 || stat.size > MAX_CONFIG_BYTES) return null;

  let buffer: Buffer;
  try {
    buffer = await fs.readFile(resolved);
  } catch {
    return null;
  }

  let decoded;
  try {
    decoded = decodeIniBuffer(buffer);
  } catch {
    return null;
  }

  const doc = parseIniText(decoded.text, resolved);
  if (doc.lines.length === 0) return null;

  const keys = listKeys(doc);
  if (keys.length === 0) return null;

  const sections = [...new Set(keys.map((entry) => entry.section).filter(Boolean))];
  const evidence: string[] = [`来源：${raw.origin}`];
  let score = 0;

  // Structure.
  score += 20;
  evidence.push(`INI 可安全解析（${sections.length} 个 section / ${keys.length} 个键）`);
  if (doc.duplicateKeys.length > 0) {
    score -= 5;
    evidence.push(`存在重复键（${doc.duplicateKeys.length} 处），已降分`);
  }

  // Layout.
  const lowerPath = lower(resolved);
  if (lowerPath.includes(`${path.sep}saved${path.sep}config${path.sep}`)) {
    score += 15;
    evidence.push('标准 Saved/Config 布局');
  } else if (lowerPath.includes('my games')) {
    score += 10;
    evidence.push('Documents/My Games 布局');
  } else if (lowerPath.includes(`${path.sep}saved${path.sep}`)) {
    score += 6;
    evidence.push('位于 Saved 目录内');
  } else {
    score += 3;
  }

  // Identity: the file lives in (or under) the project's own directory.
  const project = game.projectName ? lower(game.projectName) : null;
  const rootLower = lower(raw.root);
  if (project && (rootLower.includes(project) || lowerPath.includes(project))) {
    score += 15;
    evidence.push(`路径包含项目名 ${game.projectName}`);
  }

  // Identity: Unreal markers.
  const hasUeSection = sections.some(
    (section) => lower(section) === lower(UE_QUALITY_SECTION),
  );
  const hasSgKeys = keys.some((entry) => lower(entry.key).startsWith('sg.'));
  if (hasUeSection || hasSgKeys) {
    score += 10;
    evidence.push(hasUeSection ? '包含 GameUserSettings section' : '包含 sg.* 画质键');
  }

  // Identity: game name appears in a section or key.
  if (project && (sections.some((section) => lower(section).includes(project)) || keys.some((entry) => lower(entry.key).includes(project)))) {
    score += 10;
    evidence.push('section/key 与项目名相关');
  }

  // Identity: a whitelisted key is present.
  if (options.knownKeys && options.knownKeys.length > 0) {
    const known = new Set(options.knownKeys.map((key) => lower(key)));
    if (keys.some((entry) => known.has(lower(entry.key)))) {
      score += 5;
      evidence.push('包含白名单中的键');
    }
  }

  // Freshness.
  const ageDays = daysSince(stat.mtimeMs, now);
  if (ageDays <= FRESH_DAYS) {
    score += 10;
    evidence.push('最近 7 天内有写入');
  } else if (ageDays <= RECENT_DAYS) {
    score += 5;
    evidence.push('最近 30 天内有写入');
  }

  // Source confidence.
  score += raw.source === 'local-probe' ? 10 : 6;

  const confidence = Math.max(0, Math.min(100, Math.round(score)));
  const grade = confidence >= 75 ? 'high' : confidence >= 60 ? 'medium' : 'low';

  return {
    candidate: {
      path: resolved,
      root: path.resolve(raw.root),
      template: raw.template,
      source: raw.source,
      confidence,
      grade,
      evidence: [...new Set(evidence)],
      verified: false,
      discoveredAt: now.toISOString(),
      runId: options.runId ?? null,
      sizeBytes: stat.size,
      modifiedAt: new Date(stat.mtimeMs).toISOString(),
    },
    sections,
    keyCount: keys.length,
  };
}

/**
 * Turn an agent hypothesis into bounded local candidates.
 *
 * A relative template is combined with known roots only; the agent cannot
 * invent arbitrary absolute paths. Absolute paths are kept only when they fall
 * inside a discovery root, and verification still has to pass.
 */
export function expandHypothesis(
  hypothesis: { path?: string | null; template?: string | null },
  game: GameInstallation,
  roots: DiscoveryRoots,
): RawPathCandidate[] {
  const out: RawPathCandidate[] = [];
  const project = game.projectName;

  if (hypothesis.path && path.isAbsolute(hypothesis.path)) {
    if (isPathInsideAny(hypothesis.path, roots.roots)) {
      out.push({
        path: path.resolve(hypothesis.path),
        root: path.dirname(path.resolve(hypothesis.path)),
        template: hypothesis.template ?? null,
        source: 'agent-web',
        origin: 'Agent 提供的绝对路径',
      });
    }
    return out;
  }

  const template = (hypothesis.template ?? '').trim();
  if (template === '' || path.isAbsolute(template)) return out;

  const relative = template.replace(/^[\\/]+/, '').replace(/\//g, path.sep);
  if (relative.split(path.sep).includes('..')) return out;

  const substituted = relative
    .replace(/\{project\}/gi, project ?? '')
    .replace(/<project>/gi, project ?? '');

  const bases = new Set<string>([path.resolve(game.installDir), ...roots.projectRoots]);
  for (const root of roots.roots) bases.add(root);

  let combinations = 0;
  for (const base of bases) {
    if (combinations >= 24) break;
    combinations += 1;
    out.push({
      path: path.resolve(base, substituted),
      root: base,
      template,
      source: 'agent-web',
      origin: 'Agent 提供的相对模板',
    });
  }

  return out;
}

/** Merge candidates by path, keeping the highest confidence and verified flag. */
export function mergeCandidates(
  existing: ConfigPathCandidate[],
  incoming: ConfigPathCandidate[],
): ConfigPathCandidate[] {
  const map = new Map<string, ConfigPathCandidate>();
  for (const candidate of existing) map.set(lower(candidate.path), candidate);
  for (const candidate of incoming) {
    const key = lower(candidate.path);
    const previous = map.get(key);
    if (!previous) {
      map.set(key, candidate);
      continue;
    }
    map.set(key, {
      ...previous,
      ...candidate,
      verified: previous.verified || candidate.verified,
      confidence: Math.max(previous.confidence, candidate.confidence),
      grade:
        previous.confidence >= candidate.confidence ? previous.grade : candidate.grade,
      evidence: [...new Set([...previous.evidence, ...candidate.evidence])],
    });
  }
  return [...map.values()].sort((a, b) => b.confidence - a.confidence);
}
