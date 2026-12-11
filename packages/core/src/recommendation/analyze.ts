import type {
  BottleneckFinding,
  GameAnalysis,
  GameInstallation,
  HardwareProfile,
  HardwareScore,
  SettingDefinition,
} from '../types.js';
import { chooseTier, presetLabel } from './presets.js';
import { primaryGpu, scoreHardware, TIER_ORDER, tierIndex, type QualityTier } from './score.js';

function settingTierOf(definition: SettingDefinition, value: string | null): QualityTier | null {
  if (!definition.tiers || value === null) return null;
  for (const tier of TIER_ORDER) {
    if (definition.tiers[tier] === value) return tier;
  }
  return null;
}

export function findBottleneck(profile: HardwareProfile, score: HardwareScore): BottleneckFinding {
  const gpu = primaryGpu(profile);
  const candidates: Array<{ component: BottleneckFinding['component']; score: number }> = [];
  if (score.gpu !== null) candidates.push({ component: 'gpu', score: score.gpu });
  if (score.cpu !== null) candidates.push({ component: 'cpu', score: score.cpu });
  if (score.vram !== null && score.gpu !== null && score.vram < score.gpu - 8) {
    candidates.push({ component: 'vram', score: score.vram });
  }
  if (score.memory !== null && score.memory < 60) {
    candidates.push({ component: 'memory', score: score.memory });
  }

  if (candidates.length === 0) {
    return { component: 'unknown', confidence: 'unknown', summary: '缺少足够的硬件数据进行瓶颈判断。' };
  }

  candidates.sort((a, b) => a.score - b.score);
  const worst = candidates[0];
  const strongest = candidates[candidates.length - 1];

  if (worst.score >= 85) {
    return {
      component: 'unknown',
      confidence: score.confidence,
      summary: '各部件评分都较高，没有明显短板；实际表现取决于游戏本身和分辨率。',
    };
  }

  const labels: Record<BottleneckFinding['component'], string> = {
    gpu: '显卡',
    cpu: 'CPU',
    vram: '显存',
    memory: '内存',
    unknown: '整体',
  };

  const confidence =
    worst.score < 35 || strongest.score - worst.score >= 25 ? 'medium' : score.confidence;

  let detail = `${labels[worst.component]}评分 ${worst.score}/100 是当前最低项，可能是主要限制。`;
  if (worst.component === 'gpu' && gpu) detail += `（${gpu.name}）`;
  if (worst.component === 'vram' && gpu?.vramBytes) {
    detail += `（${(gpu.vramBytes / 1024 ** 3).toFixed(0)} GB 显存）`;
  }

  return { component: worst.component, confidence, summary: detail };
}

export interface AnalyzeInput {
  game: GameInstallation;
  settings: SettingDefinition[];
  currentValues: Record<string, string>;
  hardware: HardwareProfile;
  preset?: 'performance' | 'balanced' | 'quality';
}

/**
 * Produce the AI analysis shown in the app.
 *
 * It intentionally contains no FPS prediction: without measurement there is no
 * numeric basis for one, so the uncertainty list says so explicitly.
 */
export function analyzeGame(input: AnalyzeInput): GameAnalysis {
  const score = scoreHardware(input.hardware);
  const bottleneck = findBottleneck(input.hardware, score);
  const preset = input.preset ?? 'balanced';
  const uncertainty: string[] = [];

  const settingsMatches: GameAnalysis['settingsMatches'] = [];
  for (const definition of input.settings) {
    const id = `${definition.section}::${definition.key}`;
    const current = input.currentValues[id];
    if (current === undefined) continue;
    const recommendedTier = chooseTier(definition, preset, score);
    if (!recommendedTier) continue;
    const recommended = definition.tiers?.[recommendedTier];
    if (recommended === undefined) continue;

    const currentTier = settingTierOf(definition, current);
    let verdict: GameAnalysis['settingsMatches'][number]['verdict'] = 'unknown';
    if (currentTier) {
      const delta = tierIndex(currentTier) - tierIndex(recommendedTier);
      if (delta <= -2) verdict = 'below-hardware';
      else if (delta >= 2) verdict = 'above-hardware';
      else verdict = 'matched';
    }

    settingsMatches.push({
      setting: `${definition.label}（${definition.key}）`,
      current,
      recommended,
      verdict,
      note:
        currentTier === null
          ? '当前值不在已知档位中，无法判断等级。'
          : `当前约 ${currentTier} 档，${presetLabel(preset)}预设建议 ${recommendedTier} 档。`,
    });
  }

  if (score.confidence !== 'high') {
    uncertainty.push('硬件型号识别置信度不足，评分是估算值。');
  }
  if (!input.hardware.cpu) uncertainty.push('CPU 信息缺失，无法判断 CPU 侧瓶颈。');
  if (primaryGpu(input.hardware)?.vramBytes === null) {
    uncertainty.push('显存大小未知，纹理相关建议偏保守。');
  }
  uncertainty.push('未运行性能基准测试，本工具不会预测具体 FPS 提升。');
  uncertainty.push('不同游戏的参数实际效果不同，建议在游戏内验证后再保留修改。');

  return {
    gameId: input.game.id,
    hardware: input.hardware,
    score,
    bottleneck,
    settingsMatches,
    uncertainty,
  };
}
