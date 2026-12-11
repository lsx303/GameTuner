import path from 'node:path';
import { sha256 } from '../security/hash.js';
import type { EngineId, GameInstallation } from '../types.js';
import type { InstallCandidate } from './candidates.js';
import type { CommandRunner } from '../system/command.js';
import { readExecutableProductVersion } from '../system/file-version.js';
import {
  detectUnrealGame,
  candidateConfigRoots,
  inferEngineFromVersionString,
} from '../adapters/unreal/detect.js';

export interface IdentifyOptions {
  env?: NodeJS.ProcessEnv;
  /** Extra config roots coming from a verified knowledge entry. */
  extraConfigRoots?: string[];
  /** Used to read the executable's version resource for packaged games. */
  runner?: CommandRunner;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32);
}

export function installationId(candidate: InstallCandidate): string {
  if (candidate.source === 'steam' && candidate.appId) return `steam:${candidate.appId}`;
  if (candidate.source === 'epic' && candidate.appId) return `epic:${slug(candidate.appId)}`;
  return `path:${sha256(path.resolve(candidate.installDir)).slice(0, 16)}`;
}

function pickExecutable(executables: Array<{ path: string; name: string }>): string | null {
  if (executables.length === 0) return null;
  const shipping = executables.find((entry) =>
    /-win64-shipping\.exe$/i.test(entry.name),
  );
  if (shipping) return shipping.path;
  const nonEditor = executables.find((entry) => !/editor/i.test(entry.name));
  return (nonEditor ?? executables[0]).path;
}

/**
 * Turn a launcher candidate into an identified installation.
 *
 * Engine, version, executable and config roots all come from local evidence.
 * Nothing is assumed from the game's display name except a directory candidate
 * that must already exist.
 */
export async function identifyCandidate(
  candidate: InstallCandidate,
  options: IdentifyOptions = {},
): Promise<GameInstallation> {
  const detection = await detectUnrealGame(candidate.installDir);
  const executable = pickExecutable(detection.executables);
  const warnings = [...detection.warnings];
  const evidence = [...candidate.evidence, ...detection.markers];

  let engine: EngineId = detection.engine;
  let engineVersion = detection.engineVersion;

  // Packaged games ship without a .uproject; their binaries still carry the
  // engine build string, which is real local evidence rather than a guess.
  if (engine === 'unknown' && executable && options.runner) {
    const productVersion = await readExecutableProductVersion(options.runner, executable);
    const inferred = inferEngineFromVersionString(productVersion);
    if (inferred) {
      engine = inferred.engine;
      engineVersion = inferred.version;
      evidence.push(`可执行文件版本 ${productVersion} → 推断为 ${inferred.engine} ${inferred.version}`);
      const index = warnings.findIndex((warning) => warning.includes('未找到 .uproject'));
      if (index !== -1) warnings.splice(index, 1);
    } else if (productVersion) {
      warnings.push(`可执行文件版本字符串 "${productVersion}" 无法解析为引擎版本。`);
    }
  }

  let projectName = detection.project?.name ?? null;
  if (!projectName && executable) {
    projectName = path.basename(executable, path.extname(executable)).replace(/-win64-shipping$/i, '');
    warnings.push(
      `未找到 .uproject，配置目录按可执行文件名 "${projectName}" 定位，需要人工确认后再写入。`,
    );
  }

  let configRoots: string[] = [];
  if (projectName) {
    configRoots = await candidateConfigRoots(candidate.installDir, projectName, {
      env: options.env,
      extraRoots: options.extraConfigRoots,
    });
  }

  if (configRoots.length === 0) {
    warnings.push('未找到任何已存在的配置目录，只能查看游戏信息。');
  }

  evidence.push(
    ...(detection.project ? [`uproject: ${detection.project.path}`] : []),
    ...(engineVersion ? [`引擎版本 ${engineVersion}`] : []),
  );

  return {
    id: installationId(candidate),
    name: candidate.name,
    engine,
    engineVersion,
    installDir: path.resolve(candidate.installDir),
    executable,
    projectName,
    appId: candidate.appId,
    configRoots,
    discoveredBy: [candidate.source],
    evidence,
    verifiedConfig: configRoots.length > 0,
    warnings,
  };
}

export async function identifyCandidates(
  candidates: InstallCandidate[],
  options: IdentifyOptions = {},
): Promise<GameInstallation[]> {
  const installations: GameInstallation[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const key = path.resolve(candidate.installDir).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    installations.push(await identifyCandidate(candidate, options));
  }

  installations.sort((a, b) => a.name.localeCompare(b.name));
  return installations;
}
