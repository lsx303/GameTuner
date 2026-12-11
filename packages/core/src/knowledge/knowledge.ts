import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  GameInstallation,
  GameWhitelist,
  SettingDefinition,
  ValidationIssue,
  WhitelistMatch,
} from '../types.js';

export interface KnowledgeMatchRules {
  /** Executable base names, lower-case, without ".exe" is also accepted. */
  exeNames?: string[];
  steamAppIds?: string[];
  epicAppNames?: string[];
  projectNames?: string[];
  installDirNames?: string[];
}

export interface GameKnowledgeEntry extends GameWhitelist {
  schemaVersion: 1;
  /** Same value as `gameId`; kept explicit for readability at the call site. */
  id: string;
  match: KnowledgeMatchRules;
}

export interface KnowledgeLoadResult {
  entries: GameKnowledgeEntry[];
  issues: ValidationIssue[];
}

const ENGINE_VALUES = new Set(['unreal4', 'unreal5', 'unity', 'source', 'source2', 'custom', 'unknown']);
const KIND_VALUES = new Set(['int', 'bool', 'float', 'enum', 'string']);

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

export function validateSettingDefinition(raw: unknown, index: number): {
  setting: SettingDefinition | null;
  issues: ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];
  if (typeof raw !== 'object' || raw === null) {
    return {
      setting: null,
      issues: [{ severity: 'error', code: 'setting-not-object', message: `设置项 #${index} 不是对象。` }],
    };
  }
  const record = raw as Record<string, unknown>;
  const section = typeof record.section === 'string' ? record.section : '';
  const key = typeof record.key === 'string' ? record.key : '';
  const label = typeof record.label === 'string' ? record.label : key;
  const kind = typeof record.kind === 'string' ? record.kind : '';

  if (!section || !key) {
    issues.push({
      severity: 'error',
      code: 'setting-missing-key',
      message: `设置项 #${index} 缺少 section 或 key。`,
    });
  }
  if (!KIND_VALUES.has(kind)) {
    issues.push({
      severity: 'error',
      code: 'setting-bad-kind',
      message: `设置项 ${section}::${key} 的 kind "${kind}" 不受支持。`,
    });
  }

  const tiers = record.tiers;
  let normalizedTiers: SettingDefinition['tiers'];
  if (tiers && typeof tiers === 'object') {
    const typed = tiers as Record<string, unknown>;
    normalizedTiers = {};
    for (const tier of ['low', 'medium', 'high', 'epic'] as const) {
      const value = typed[tier];
      if (typeof value === 'string' || typeof value === 'number') {
        normalizedTiers[tier] = String(value);
      }
    }
  }

  const setting: SettingDefinition = {
    section,
    key,
    label,
    description: typeof record.description === 'string' ? record.description : '',
    kind: (KIND_VALUES.has(kind) ? kind : 'int') as SettingDefinition['kind'],
    allowedValues: asStringArray(record.allowedValues),
    min: typeof record.min === 'number' ? record.min : undefined,
    max: typeof record.max === 'number' ? record.max : undefined,
    tiers: normalizedTiers,
    heuristic: record.heuristic === true,
    source: typeof record.source === 'string' ? record.source : 'unknown',
  };

  return { setting, issues };
}

export function validateKnowledgeEntry(raw: unknown, file: string): {
  entry: GameKnowledgeEntry | null;
  issues: ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];
  const fail = (code: string, message: string) => ({
    entry: null,
    issues: [...issues, { severity: 'error' as const, code, message }],
  });

  if (typeof raw !== 'object' || raw === null) {
    return fail('entry-not-object', `${file}: 内容不是对象。`);
  }
  const record = raw as Record<string, unknown>;

  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  const engine = typeof record.engine === 'string' ? record.engine : '';
  if (!id || !/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(id)) {
    return fail('entry-bad-id', `${file}: id 缺失或格式非法（只允许字母数字和 ._-）。`);
  }
  if (!name) return fail('entry-bad-name', `${file}: name 缺失。`);
  if (!ENGINE_VALUES.has(engine)) return fail('entry-bad-engine', `${file}: engine "${engine}" 不受支持。`);

  const matchRaw = record.match;
  const match: KnowledgeMatchRules = {};
  if (matchRaw && typeof matchRaw === 'object') {
    const typed = matchRaw as Record<string, unknown>;
    match.exeNames = asStringArray(typed.exeNames).map((value) => value.toLowerCase());
    match.steamAppIds = asStringArray(typed.steamAppIds);
    match.epicAppNames = asStringArray(typed.epicAppNames);
    match.projectNames = asStringArray(typed.projectNames).map((value) => value.toLowerCase());
    match.installDirNames = asStringArray(typed.installDirNames).map((value) => value.toLowerCase());
  }
  const hasMatchRule =
    (match.exeNames?.length ?? 0) +
      (match.steamAppIds?.length ?? 0) +
      (match.epicAppNames?.length ?? 0) +
      (match.projectNames?.length ?? 0) +
      (match.installDirNames?.length ?? 0) >
    0;
  if (!hasMatchRule) {
    issues.push({
      severity: 'warning',
      code: 'entry-no-match-rule',
      message: `${file}: 没有任何 match 规则，该条目永远不会被识别。`,
    });
  }

  const settings: SettingDefinition[] = [];
  const settingsRaw = Array.isArray(record.settings) ? record.settings : [];
  settingsRaw.forEach((rawSetting, index) => {
    const result = validateSettingDefinition(rawSetting, index);
    issues.push(...result.issues);
    if (result.setting) settings.push(result.setting);
  });
  if (settings.length === 0) {
    return fail('entry-no-settings', `${file}: 没有任何可用设置项。`);
  }

  const configFilesRaw = Array.isArray(record.configFiles) ? record.configFiles : [];
  const configFiles: GameWhitelist['configFiles'] = [];
  for (const rawFile of configFilesRaw) {
    if (typeof rawFile !== 'object' || rawFile === null) continue;
    const typed = rawFile as Record<string, unknown>;
    const kind = typed.kind;
    const relativePath = typed.relativePath;
    if (typeof kind !== 'string' || typeof relativePath !== 'string') continue;
    if (!['GameUserSettings', 'Engine', 'Scalability', 'Other'].includes(kind)) {
      issues.push({
        severity: 'error',
        code: 'entry-bad-config-kind',
        message: `${file}: 配置文件类型 "${kind}" 不受支持。`,
      });
      continue;
    }
    if (relativePath.includes('..') || path.isAbsolute(relativePath)) {
      issues.push({
        severity: 'error',
        code: 'entry-bad-relative-path',
        message: `${file}: 配置文件名 "${relativePath}" 必须是配置目录内的相对路径。`,
      });
      continue;
    }
    configFiles.push({ kind: kind as GameWhitelist['configFiles'][number]['kind'], relativePath });
  }
  if (configFiles.length === 0) {
    configFiles.push({ kind: 'GameUserSettings', relativePath: 'GameUserSettings.ini' });
  }

  const entry: GameKnowledgeEntry = {
    schemaVersion: 1,
    id,
    gameName: name,
    gameId: id,
    engine: engine as GameKnowledgeEntry['engine'],
    engineVersions: asStringArray(record.engineVersions),
    configFiles,
    settings,
    verified: record.verified === true,
    verifiedAt: typeof record.verifiedAt === 'string' ? record.verifiedAt : null,
    verifiedBy: typeof record.verifiedBy === 'string' ? record.verifiedBy : null,
    evidence: typeof record.evidence === 'string' ? record.evidence : '',
    notes: typeof record.notes === 'string' ? record.notes : '',
    match,
  };

  if (entry.verified && (!entry.verifiedAt || !entry.verifiedBy || !entry.evidence)) {
    issues.push({
      severity: 'error',
      code: 'entry-unsubstantiated-verification',
      message: `${file}: verified 为 true，但缺少 verifiedAt / verifiedBy / evidence，已按未验证处理。`,
    });
    entry.verified = false;
  }

  return { entry, issues };
}

export async function loadKnowledgeDirectory(dir: string): Promise<KnowledgeLoadResult> {
  const entries: GameKnowledgeEntry[] = [];
  const issues: ValidationIssue[] = [];
  let files: string[] = [];
  try {
    files = await fs.readdir(dir);
  } catch {
    return {
      entries,
      issues: [
        {
          severity: 'warning',
          code: 'knowledge-dir-missing',
          message: `游戏知识库目录不存在：${dir}。仅使用内置通用设置。`,
        },
      ],
    };
  }

  for (const file of files.sort()) {
    if (!file.toLowerCase().endsWith('.json')) continue;
    const full = path.join(dir, file);
    try {
      const raw = await fs.readFile(full, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      const result = validateKnowledgeEntry(parsed, file);
      issues.push(...result.issues);
      if (result.entry) entries.push(result.entry);
    } catch (error) {
      issues.push({
        severity: 'error',
        code: 'knowledge-file-invalid',
        message: `${file}: 无法解析（${(error as Error).message}）。`,
      });
    }
  }

  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      issues.push({
        severity: 'error',
        code: 'knowledge-duplicate-id',
        message: `游戏知识库中存在重复 id：${entry.id}。`,
      });
    }
    seen.add(entry.id);
  }

  return { entries, issues };
}

export function knowledgeToWhitelist(entry: GameKnowledgeEntry): GameWhitelist {
  return {
    gameId: entry.id,
    gameName: entry.gameName,
    engine: entry.engine,
    engineVersions: entry.engineVersions,
    configFiles: entry.configFiles,
    settings: entry.settings,
    verified: entry.verified,
    verifiedAt: entry.verifiedAt,
    verifiedBy: entry.verifiedBy,
    evidence: entry.evidence,
    notes: entry.notes,
  };
}

function basenameNoExt(value: string): string {
  const base = path.basename(value).toLowerCase();
  return base.endsWith('.exe') ? base.slice(0, -4) : base;
}

/** Match a knowledge entry against an identified installation. */
export function matchKnowledgeEntry(
  entry: GameKnowledgeEntry,
  game: GameInstallation,
): { matched: boolean; versionMatched: boolean; reasons: string[] } {
  const reasons: string[] = [];
  let matched = false;

  if (game.appId && entry.match.steamAppIds?.includes(game.appId)) {
    matched = true;
    reasons.push(`Steam AppID ${game.appId} 匹配`);
  }
  if (game.appId && entry.match.epicAppNames?.includes(game.appId)) {
    matched = true;
    reasons.push(`Epic AppName ${game.appId} 匹配`);
  }

  if (game.executable) {
    const exe = basenameNoExt(game.executable);
    if (entry.match.exeNames?.some((candidate) => basenameNoExt(candidate) === exe)) {
      matched = true;
      reasons.push(`可执行文件 ${path.basename(game.executable)} 匹配`);
    }
  }

  if (game.projectName) {
    const project = game.projectName.toLowerCase();
    if (entry.match.projectNames?.includes(project)) {
      matched = true;
      reasons.push(`项目名 ${game.projectName} 匹配`);
    }
  }

  const installName = path.basename(game.installDir).toLowerCase();
  if (entry.match.installDirNames?.includes(installName)) {
    matched = true;
    reasons.push(`安装目录名 ${installName} 匹配`);
  }

  let versionMatched = true;
  if (entry.engineVersions.length > 0) {
    if (!game.engineVersion) {
      versionMatched = false;
      reasons.push('无法确认引擎版本，白名单版本条件未满足');
    } else {
      versionMatched = entry.engineVersions.includes(game.engineVersion);
      if (!versionMatched) {
        reasons.push(
          `引擎版本 ${game.engineVersion} 不在已验证列表 [${entry.engineVersions.join(', ')}] 中`,
        );
      }
    }
  }

  return { matched, versionMatched, reasons };
}

/** Resolve the whitelist for an installation: the first matching entry wins. */
export function findWhitelistForGame(
  entries: GameKnowledgeEntry[],
  game: GameInstallation,
): WhitelistMatch {
  const matches = entries
    .map((entry) => ({ entry, ...matchKnowledgeEntry(entry, game) }))
    .filter((candidate) => candidate.matched);

  if (matches.length === 0) {
    return { matched: false, reason: '该游戏没有匹配的白名单条目，仅支持只读查看。' };
  }

  matches.sort((a, b) => {
    const verifiedDelta = Number(b.entry.verified) - Number(a.entry.verified);
    if (verifiedDelta !== 0) return verifiedDelta;
    return Number(b.versionMatched) - Number(a.versionMatched);
  });

  const best = matches[0];
  return {
    matched: true,
    whitelist: knowledgeToWhitelist(best.entry),
    versionMatched: best.versionMatched,
  };
}
