import type { HardwareScore, PatchOperation, PresetId, SettingDefinition } from '../types.js';
import { qualityReason } from './reasons.js';
import { tierIndex, type QualityTier } from './score.js';

export interface PresetDefinition {
  id: PresetId;
  label: string;
  description: string;
  target: string;
}

export const PRESETS: PresetDefinition[] = [
  {
    id: 'performance',
    label: '性能优先',
    description: '降低对帧率影响最大的画质项，纹理尽量保留。',
    target: '稳定帧率',
  },
  {
    id: 'balanced',
    label: '均衡模式',
    description: '在画质和帧率之间取中，适合大多数显卡。',
    target: '平衡体验',
  },
  {
    id: 'quality',
    label: '画质优先',
    description: '在硬件允许范围内提高画质等级。',
    target: '画面细节',
  },
];

export function presetLabel(preset: PresetId): string {
  return PRESETS.find((entry) => entry.id === preset)?.label ?? preset;
}

function qualityFromScore(score: number | null, preset: PresetId): QualityTier {
  const value = score ?? 50;
  if (preset === 'performance') return value >= 70 ? 'medium' : 'low';
  if (preset === 'balanced') {
    if (value >= 80) return 'high';
    if (value >= 45) return 'medium';
    return 'low';
  }
  if (value >= 85) return 'epic';
  if (value >= 60) return 'high';
  if (value >= 35) return 'medium';
  return 'low';
}

const VRAM_DRIVEN = /texture/i;
const CPU_DRIVEN = /viewdistance/i;

/** Choose the quality tier for one setting, given the preset and hardware. */
export function chooseTier(
  setting: SettingDefinition,
  preset: PresetId,
  score: HardwareScore,
): QualityTier | null {
  if (!setting.tiers) return null;

  if (/framerate/i.test(setting.key)) {
    if (preset === 'performance') return 'low';
    if (preset === 'balanced') return 'medium';
    return 'high';
  }

  let basis: number | null;
  if (VRAM_DRIVEN.test(setting.key)) basis = score.vram;
  else if (CPU_DRIVEN.test(setting.key)) basis = score.cpu;
  else basis = score.gpu;

  let tier = qualityFromScore(basis, preset);

  // Texture quality is bounded by VRAM: never exceed "high" without 8 GB+.
  if (VRAM_DRIVEN.test(setting.key) && (score.vram === null || score.vram < 78)) {
    if (tier === 'epic') tier = 'high';
    if (score.vram === null && tierIndex(tier) > tierIndex('medium')) tier = 'medium';
  }

  return tier;
}

export interface BuildOperationsResult {
  operations: PatchOperation[];
  skipped: Array<{ setting: string; reason: string }>;
}

/**
 * Build patch operations for every setting that already exists in the file.
 *
 * Missing keys are never inserted: a game that does not expose a key may be
 * using a different mechanism, and adding one is not a verified change.
 */
export function buildOperations(
  settings: SettingDefinition[],
  currentValues: Record<string, string>,
  preset: PresetId,
  score: HardwareScore,
): BuildOperationsResult {
  const operations: PatchOperation[] = [];
  const skipped: Array<{ setting: string; reason: string }> = [];

  for (const setting of settings) {
    const id = `${setting.section}::${setting.key}`;
    const before = currentValues[id];
    if (before === undefined) {
      skipped.push({ setting: id, reason: '配置文件中没有该键，按策略不新增。' });
      continue;
    }

    const tier = chooseTier(setting, preset, score);
    if (!tier) {
      skipped.push({ setting: id, reason: '该设置没有画质分层定义。' });
      continue;
    }
    const after = setting.tiers?.[tier];
    if (after === undefined) {
      skipped.push({ setting: id, reason: `没有 ${tier} 档的取值。` });
      continue;
    }
    if (after === before) {
      skipped.push({ setting: id, reason: `当前已是 ${tier} 档，无需修改。` });
      continue;
    }

    operations.push({
      section: setting.section,
      key: setting.key,
      before,
      after,
      reason: qualityReason(setting, preset, tier, before, after, score),
    });
  }

  return { operations, skipped };
}
