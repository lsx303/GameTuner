import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  ConfigFile,
  GameContext,
  GameEngineAdapter,
  GamePatch,
  GameSettings,
  SettingDefinition,
  ValidationIssue,
  ValidationResult,
  GameWhitelist,
} from '../../types.js';
import { findWhitelistForGame, type GameKnowledgeEntry } from '../../knowledge/knowledge.js';
import { readIniFile } from '../../ini/parser.js';
import { listKeys } from '../../ini/parser.js';
import { findSetting, GENERIC_UE_SETTINGS } from './settings-catalog.js';

const DEFAULT_FILE = 'GameUserSettings.ini';

function samePath(a: string, b: string): boolean {
  const normalize = (value: string) => path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
  return normalize(a) === normalize(b);
}

function isInside(child: string, parent: string): boolean {
  const normalize = (value: string) => path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
  const childKey = normalize(child);
  const parentKey = normalize(parent);
  return childKey === parentKey || childKey.startsWith(`${parentKey}${path.sep}`);
}

export interface UnrealAdapterOptions {
  knowledge: GameKnowledgeEntry[];
}

/**
 * Unreal Engine 4/5 adapter.
 *
 * It reads and validates configuration, and produces candidate text. It never
 * writes: all persistence goes through the shared executor so approval,
 * backups and hash checks cannot be bypassed.
 */
export class UnrealAdapter implements GameEngineAdapter {
  readonly id = 'unreal';

  private readonly knowledge: GameKnowledgeEntry[];

  constructor(options: UnrealAdapterOptions) {
    this.knowledge = options.knowledge;
  }

  async detect(game: GameContext): Promise<boolean> {
    return game.game.engine === 'unreal4' || game.game.engine === 'unreal5';
  }

  private resolveWhitelist(game: GameContext): GameWhitelist | null {
    const match = findWhitelistForGame(this.knowledge, game.game);
    return match.matched ? match.whitelist : null;
  }

  async getSupportedSettings(game: GameContext): Promise<SettingDefinition[]> {
    const whitelist = this.resolveWhitelist(game);
    const merged = new Map<string, SettingDefinition>();
    for (const setting of GENERIC_UE_SETTINGS) {
      merged.set(`${setting.section.toLowerCase()}::${setting.key.toLowerCase()}`, setting);
    }
    for (const setting of whitelist?.settings ?? []) {
      merged.set(`${setting.section.toLowerCase()}::${setting.key.toLowerCase()}`, setting);
    }
    return [...merged.values()];
  }

  /** Files the adapter is allowed to read for this game. */
  async locateConfig(game: GameContext): Promise<ConfigFile[]> {
    const whitelist = this.resolveWhitelist(game);
    const expected = whitelist?.configFiles ?? [
      { kind: 'GameUserSettings' as const, relativePath: DEFAULT_FILE },
    ];

    const found: ConfigFile[] = [];
    const seen = new Set<string>();
    for (const root of game.game.configRoots) {
      for (const entry of expected) {
        const full = path.resolve(root, entry.relativePath);
        if (!isInside(full, root)) continue;
        const key = full.toLowerCase();
        if (seen.has(key)) continue;
        try {
          const stat = await fs.stat(full);
          if (!stat.isFile()) continue;
        } catch {
          continue;
        }
        seen.add(key);
        found.push({ path: full, kind: entry.kind });
      }
    }

    found.sort((a, b) => {
      const order = { GameUserSettings: 0, Engine: 1, Scalability: 2, Other: 3 };
      return order[a.kind] - order[b.kind];
    });
    return found;
  }

  async readConfig(file: ConfigFile): Promise<GameSettings> {
    const document = await readIniFile(file.path);
    if (document.problems.length > 0) {
      // Reading is still useful for a damaged file; the plan stage will refuse to write.
      for (const problem of document.problems) {
        // eslint-disable-next-line no-console
        console.warn(`[game-tuner] ${file.path}: ${problem}`);
      }
    }
    const values: Record<string, string> = {};
    for (const key of listKeys(document)) {
      if (key.isArrayOp) continue;
      values[`${key.section}::${key.key}`] = key.value;
    }
    return { file, encoding: document.encoding, values, document };
  }

  async validatePatch(patch: GamePatch, game: GameContext): Promise<ValidationResult> {
    const issues: ValidationIssue[] = [];
    const whitelist = this.resolveWhitelist(game);

    if (!whitelist) {
      issues.push({
        severity: 'error',
        code: 'NO_WHITELIST',
        message: '该游戏没有匹配的白名单条目，不能生成可写入的修改。',
      });
      return { ok: false, issues };
    }

    if (!whitelist.verified) {
      issues.push({
        severity: 'error',
        code: 'GAME_NOT_VERIFIED',
        message: `游戏 ${whitelist.gameName} 的白名单尚未在真实安装上验证，写入被拒绝。`,
      });
    }

    const match = findWhitelistForGame(this.knowledge, game.game);
    if (match.matched && !match.versionMatched) {
      issues.push({
        severity: 'error',
        code: 'ENGINE_VERSION_UNVERIFIED',
        message: '无法确认游戏引擎版本在已验证范围内，写入被拒绝。',
      });
    }

    const supported = new Map<string, SettingDefinition>();
    for (const setting of whitelist.settings) {
      supported.set(`${setting.section.toLowerCase()}::${setting.key.toLowerCase()}`, setting);
    }

    for (const operation of patch.operations) {
      const definition = supported.get(
        `${operation.section.toLowerCase()}::${operation.key.toLowerCase()}`,
      );
      if (!definition) {
        issues.push({
          severity: 'error',
          code: 'SETTING_NOT_WHITELISTED',
          message: `参数 ${operation.section}::${operation.key} 不在该游戏的白名单中。`,
        });
        continue;
      }
      const rangeIssue = validateValue(definition, operation.value);
      if (rangeIssue) issues.push(rangeIssue);
    }

    return { ok: issues.every((issue) => issue.severity !== 'error'), issues };
  }
}

export function validateValue(
  definition: SettingDefinition,
  value: string,
): ValidationIssue | null {
  const trimmed = value.trim();
  if (definition.kind === 'bool') {
    if (!/^(true|false)$/i.test(trimmed)) {
      return {
        severity: 'error',
        code: 'VALUE_NOT_BOOLEAN',
        message: `${definition.label} 的值 "${value}" 不是布尔值。`,
      };
    }
    return null;
  }

  if (definition.kind === 'int' || definition.kind === 'float') {
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric)) {
      return {
        severity: 'error',
        code: 'VALUE_NOT_NUMERIC',
        message: `${definition.label} 的值 "${value}" 不是数字。`,
      };
    }
    if (definition.kind === 'int' && !Number.isInteger(numeric)) {
      return {
        severity: 'error',
        code: 'VALUE_NOT_INTEGER',
        message: `${definition.label} 需要整数，收到 "${value}"。`,
      };
    }
    if (definition.min !== undefined && numeric < definition.min) {
      return {
        severity: 'error',
        code: 'VALUE_BELOW_MIN',
        message: `${definition.label} 不能小于 ${definition.min}。`,
      };
    }
    if (definition.max !== undefined && numeric > definition.max) {
      return {
        severity: 'error',
        code: 'VALUE_ABOVE_MAX',
        message: `${definition.label} 不能大于 ${definition.max}。`,
      };
    }
    return null;
  }

  if (definition.allowedValues && definition.allowedValues.length > 0) {
    if (!definition.allowedValues.includes(trimmed)) {
      return {
        severity: 'error',
        code: 'VALUE_NOT_ALLOWED',
        message: `${definition.label} 只允许取值为 ${definition.allowedValues.join(', ')}。`,
      };
    }
  }

  if (trimmed === '') {
    return {
      severity: 'error',
      code: 'VALUE_EMPTY',
      message: `${definition.label} 的值不能为空。`,
    };
  }

  return null;
}

/** Helper used by the recommendation engine to look up a definition. */
export function lookupSetting(
  settings: SettingDefinition[],
  section: string,
  key: string,
): SettingDefinition | null {
  return findSetting(settings, section, key);
}
