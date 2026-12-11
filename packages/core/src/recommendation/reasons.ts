import type { HardwareScore, PresetId, SettingDefinition } from '../types.js';
import type { QualityTier } from './score.js';

const TIER_LABEL: Record<QualityTier, string> = {
  low: '低',
  medium: '中',
  high: '高',
  epic: '极高',
};

const PRESET_LABEL: Record<PresetId, string> = {
  performance: '性能优先',
  balanced: '均衡',
  quality: '画质优先',
};

function basisFor(setting: SettingDefinition, score: HardwareScore): string {
  if (/texture/i.test(setting.key)) {
    return score.vram === null ? '显存未知，按保守值处理' : `显存评分 ${score.vram}/100`;
  }
  if (/viewdistance/i.test(setting.key)) {
    return score.cpu === null ? 'CPU 信息不完整，按中性值处理' : `CPU 评分 ${score.cpu}/100`;
  }
  return score.gpu === null ? '显卡未知，按中性值处理' : `显卡评分 ${score.gpu}/100`;
}

/** Human-readable reason attached to every operation in a preview. */
export function qualityReason(
  setting: SettingDefinition,
  preset: PresetId,
  tier: QualityTier,
  before: string,
  after: string,
  score: HardwareScore,
): string {
  return (
    `${PRESET_LABEL[preset]}预设将 ${setting.label}（${setting.key}）从 ${before} 调整为 ${after} ` +
    `（${TIER_LABEL[tier]}档）；依据：${basisFor(setting, score)}。` +
    (setting.heuristic ? ' 注意：该参数在不同游戏中表现可能不同。' : '')
  );
}
