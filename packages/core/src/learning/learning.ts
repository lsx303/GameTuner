import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  GameInstallation,
  GameLearning,
  LearnedKey,
  LearningDiff,
  LearningSnapshot,
  PresetId,
  TrialChange,
} from '../types.js';
import { decodeIniBuffer } from '../ini/encoding.js';
import { listKeys, parseIniText } from '../ini/parser.js';
import { sha256 } from '../security/hash.js';

export function learnedKeyId(section: string, key: string): string {
  return `${section}::${key}`;
}

const CATEGORY_RULES: Array<[RegExp, string]> = [
  [/shadow/i, 'shadow'],
  [/texture|streaming/i, 'texture'],
  [/postprocess|bloom|dof|motionblur/i, 'postprocess'],
  [/effects|particle/i, 'effects'],
  [/viewdistance|lod/i, 'viewdistance'],
  [/foliage|vegetation/i, 'foliage'],
  [/antialiasing|aa\b|ssr|tsr|dlss|fsr/i, 'antialiasing'],
  [/reflection|lumen|raytrace|raytracing/i, 'reflection'],
  [/globalillumination|gi\b/i, 'globalillumination'],
  [/shading/i, 'shading'],
  [/volumetric|fog|cloud/i, 'volumetrics'],
  [/sky|atmosphere/i, 'sky'],
  [/framerate|fpslimit/i, 'framerate'],
  [/resolution|screenpercentage/i, 'resolution'],
  [/vsync|v-sync/i, 'vsync'],
  [/quality|scalability/i, 'quality'],
];

/** Infer a coarse category from the key name (best effort, never a guarantee). */
export function categorizeKey(key: string): string {
  for (const [pattern, category] of CATEGORY_RULES) {
    if (pattern.test(key)) return category;
  }
  return 'other';
}

export async function readLearningSnapshot(filePath: string): Promise<LearningSnapshot> {
  const buffer = await fs.readFile(filePath);
  const decoded = decodeIniBuffer(buffer);
  const doc = parseIniText(decoded.text, filePath);
  const values: Record<string, string> = {};
  for (const entry of listKeys(doc)) {
    if (entry.isArrayOp) continue;
    values[learnedKeyId(entry.section, entry.key)] = entry.value;
  }
  return { hash: sha256(buffer), at: new Date().toISOString(), values };
}

/** Keys whose value differs between two snapshots. */
export function diffSnapshots(
  before: Record<string, string>,
  after: Record<string, string>,
): TrialChange[] {
  const changes: TrialChange[] = [];
  const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const id of ids) {
    const previous = before[id] ?? null;
    const next = after[id] ?? null;
    if (previous === next) continue;
    const split = id.indexOf('::');
    if (split < 0) continue;
    changes.push({
      section: id.slice(0, split),
      key: id.slice(split + 2),
      before: previous,
      after: next,
    });
  }
  return changes;
}

/** Values the game itself is willing to write are the strongest learning signal. */
export function learnFromChanges(
  learning: GameLearning,
  changes: TrialChange[],
  now: Date,
): LearnedKey[] {
  const learned: LearnedKey[] = [];
  for (const change of changes) {
    if (change.after === null) continue;
    const id = learnedKeyId(change.section, change.key);
    const existing = learning.keys[id];
    const key: LearnedKey = existing ?? {
      section: change.section,
      key: change.key,
      category: categorizeKey(change.key),
      currentValue: null,
      observedValues: [],
      state: 'candidate',
      firstSeen: now.toISOString(),
      lastSeen: now.toISOString(),
      lastTrialId: null,
    };
    key.currentValue = change.after;
    key.observedValues = [...new Set([...key.observedValues, change.after])].slice(-12);
    key.lastSeen = now.toISOString();
    if (key.state === 'rejected' && existing) {
      // A newer game-written value re-opens the key for a fresh trial.
      key.state = 'candidate';
    }
    learning.keys[id] = key;
    learned.push(key);
  }
  learning.updatedAt = now.toISOString();
  return learned;
}

export function emptyLearning(game: GameInstallation, configPath: string): GameLearning {
  return {
    gameId: game.id,
    configPath,
    baseline: null,
    keys: {},
    trials: [],
    updatedAt: new Date().toISOString(),
  };
}

const TIER_VALUES = ['0', '1', '2', '3'];

/** Pick a trial value for one learned key, when a safe target exists. */
export function trialValueFor(key: LearnedKey, preset: PresetId): string | null {
  if (key.category === 'framerate') {
    if (preset === 'performance') return '60';
    if (preset === 'balanced') return '120';
    return '0';
  }
  if (/^(true|false)$/i.test(key.currentValue ?? '')) return null;
  const numeric = Number(key.currentValue);
  if (!Number.isFinite(numeric)) return null;
  if (!TIER_VALUES.includes(String(Math.trunc(numeric)))) return null;
  const target = preset === 'performance' ? 1 : preset === 'balanced' ? 2 : 3;
  return String(target) === String(Math.trunc(numeric)) ? null : String(target);
}

/** Build trial changes over learned keys (optionally one category). */
export function buildTrialChanges(
  learning: GameLearning,
  preset: PresetId,
  options: { categories?: string[]; maxChanges?: number } = {},
): TrialChange[] {
  const changes: TrialChange[] = [];
  const max = options.maxChanges ?? 5;
  const categories = options.categories ? new Set(options.categories) : null;
  for (const key of Object.values(learning.keys)) {
    if (changes.length >= max) break;
    if (key.state === 'rejected') continue;
    if (categories && !categories.has(key.category)) continue;
    if (key.currentValue === null) continue;
    const after = trialValueFor(key, preset);
    if (after === null) continue;
    changes.push({ section: key.section, key: key.key, before: key.currentValue, after });
  }
  return changes;
}

/** Compare a trial's expected values with the file after the game exited. */
export function evaluateTrial(
  changes: TrialChange[],
  currentValues: Record<string, string>,
): { honored: TrialChange[]; reverted: TrialChange[] } {
  const honored: TrialChange[] = [];
  const reverted: TrialChange[] = [];
  for (const change of changes) {
    const id = learnedKeyId(change.section, change.key);
    if (currentValues[id] === change.after) honored.push(change);
    else reverted.push(change);
  }
  return { honored, reverted };
}

/** Read the current values of a config file (null when unreadable). */
export async function readConfigValues(filePath: string): Promise<Record<string, string> | null> {
  try {
    const snapshot = await readLearningSnapshot(filePath);
    return snapshot.values;
  } catch {
    return null;
  }
}

export function resolveConfigPathForLearning(game: GameInstallation): string | null {
  return game.configRoots.length > 0
    ? path.join(game.configRoots[0] as string, 'GameUserSettings.ini')
    : null;
}
