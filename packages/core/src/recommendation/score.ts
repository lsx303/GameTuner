import type { Confidence, GpuInfo, HardwareProfile, HardwareScore } from '../types.js';

export type QualityTier = 'low' | 'medium' | 'high' | 'epic';

export const TIER_ORDER: QualityTier[] = ['low', 'medium', 'high', 'epic'];

export function tierIndex(tier: QualityTier): number {
  return TIER_ORDER.indexOf(tier);
}

export function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

interface GpuPattern {
  pattern: RegExp;
  score: number;
}

/**
 * Rough relative GPU performance table.
 *
 * Scores are deliberately coarse: the tool never promises FPS numbers, and an
 * unknown card falls back to a neutral score with low confidence.
 */
const GPU_PATTERNS: GpuPattern[] = [
  { pattern: /\b(rtx\s*5090|rtx\s*4090)\b/i, score: 100 },
  { pattern: /\b(rtx\s*5080|rtx\s*4080)\b/i, score: 92 },
  { pattern: /\b(rtx\s*5070\s*ti|rtx\s*4070\s*ti|rtx\s*3090)\b/i, score: 84 },
  { pattern: /\b(rtx\s*5070|rtx\s*4070|rtx\s*3080)\b/i, score: 76 },
  { pattern: /\b(rtx\s*5060\s*ti|rtx\s*4060\s*ti|rtx\s*3070)\b/i, score: 68 },
  { pattern: /\b(rtx\s*5060|rtx\s*4060|rtx\s*3060)\b/i, score: 58 },
  { pattern: /\b(rtx\s*2080|rtx\s*2070|rtx\s*2060)\b/i, score: 52 },
  { pattern: /\b(gtx\s*1660|gtx\s*1070|gtx\s*1080)\b/i, score: 42 },
  { pattern: /\b(gtx\s*1650|gtx\s*1060|gtx\s*980)\b/i, score: 35 },
  { pattern: /\b(gtx\s*1050|gtx\s*970)\b/i, score: 26 },
  { pattern: /\b(rx\s*9070\s*xt|rx\s*7900\s*xtx)\b/i, score: 94 },
  { pattern: /\b(rx\s*9070|rx\s*7900\s*xt|rx\s*6950)\b/i, score: 86 },
  { pattern: /\b(rx\s*7800\s*xt|rx\s*6900|rx\s*6800)\b/i, score: 76 },
  { pattern: /\b(rx\s*7700\s*xt|rx\s*6800\s*xt|rx\s*6700)\b/i, score: 66 },
  { pattern: /\b(rx\s*7600|rx\s*6600\s*xt|rx\s*5700\s*xt)\b/i, score: 54 },
  { pattern: /\b(rx\s*6600|rx\s*5600\s*xt|rx\s*580)\b/i, score: 44 },
  { pattern: /\b(rx\s*6500|rx\s*5500)\b/i, score: 30 },
  { pattern: /\b(arc\s*a770|arc\s*b580)\b/i, score: 62 },
  { pattern: /\b(arc\s*a750|arc\s*a580|arc\s*b570)\b/i, score: 54 },
  { pattern: /\b(arc\s*a380)\b/i, score: 34 },
  { pattern: /\b(intel\s*(uhd|iris)|radeon\s*(vega|graphics)|vega\s*\d+)\b/i, score: 18 },
];

export interface GpuScoreResult {
  score: number | null;
  confidence: Confidence;
  matchedPattern: string | null;
  note: string;
}

export function scoreGpu(gpu: GpuInfo | null): GpuScoreResult {
  if (!gpu) {
    return { score: null, confidence: 'unknown', matchedPattern: null, note: '未检测到可用显卡。' };
  }
  for (const entry of GPU_PATTERNS) {
    const match = entry.pattern.exec(gpu.name);
    if (match) {
      return {
        score: entry.score,
        confidence: 'high',
        matchedPattern: match[0],
        note: `按型号 "${match[0]}" 归类为 ${entry.score} 分档。`,
      };
    }
  }
  return {
    score: 50,
    confidence: 'low',
    matchedPattern: null,
    note: `显卡型号 "${gpu.name}" 不在性能参考表中，按中性 50 分估算。`,
  };
}

/** Pick the primary GPU: prefer a discrete vendor over integrated graphics. */
export function primaryGpu(profile: HardwareProfile): GpuInfo | null {
  if (profile.gpus.length === 0) return null;
  const discrete = profile.gpus.find((gpu) => /\b(nvidia|amd)\b/i.test(gpu.vendor));
  return discrete ?? profile.gpus[0];
}

export function scoreVram(gpu: GpuInfo | null): number | null {
  if (!gpu || gpu.vramBytes === null) return null;
  const gb = gpu.vramBytes / 1024 ** 3;
  if (gb < 3) return 20;
  if (gb < 4) return 28;
  if (gb < 6) return 40;
  if (gb < 8) return 55;
  if (gb < 10) return 68;
  if (gb < 12) return 78;
  if (gb < 16) return 86;
  if (gb < 20) return 94;
  return 100;
}

export function scoreCpu(profile: HardwareProfile): number | null {
  const cpu = profile.cpu;
  if (!cpu || cpu.cores <= 0) return null;
  const threads = cpu.logicalProcessors || cpu.cores;
  let base: number;
  if (threads >= 24) base = 95;
  else if (threads >= 16) base = 88;
  else if (threads >= 12) base = 78;
  else if (threads >= 8) base = 66;
  else if (threads >= 6) base = 52;
  else if (threads >= 4) base = 38;
  else base = 25;

  if (cpu.maxClockMhz && cpu.maxClockMhz >= 4500) base += 5;
  else if (cpu.maxClockMhz && cpu.maxClockMhz < 2600) base -= 5;
  return clampScore(base);
}

export function scoreMemory(profile: HardwareProfile): number | null {
  const memory = profile.memory;
  if (!memory || memory.totalBytes <= 0) return null;
  const gb = memory.totalBytes / 1024 ** 3;
  if (gb < 8) return 30;
  if (gb < 12) return 42;
  if (gb < 16) return 58;
  if (gb < 24) return 72;
  if (gb < 32) return 82;
  if (gb < 48) return 90;
  return 96;
}

/** Combine component scores into one hardware score with a confidence label. */
export function scoreHardware(profile: HardwareProfile): HardwareScore {
  const gpu = primaryGpu(profile);
  const gpuResult = scoreGpu(gpu);
  const vram = scoreVram(gpu);
  const cpu = scoreCpu(profile);
  const memory = scoreMemory(profile);

  const notes: string[] = [gpuResult.note];
  if (vram === null && gpu) notes.push('显存大小未知，纹理质量建议偏保守。');
  if (cpu === null) notes.push('CPU 信息不完整。');
  if (memory === null) notes.push('内存大小未知。');

  const parts: Array<{ value: number | null; weight: number }> = [
    { value: gpuResult.score, weight: 0.55 },
    { value: cpu, weight: 0.2 },
    { value: vram, weight: 0.15 },
    { value: memory, weight: 0.1 },
  ];
  let total = 0;
  let weightSum = 0;
  for (const part of parts) {
    if (part.value === null) continue;
    total += part.value * part.weight;
    weightSum += part.weight;
  }
  const overall = weightSum > 0 ? clampScore(total / weightSum) : null;

  let confidence: Confidence = 'unknown';
  if (gpuResult.confidence === 'high' && vram !== null) confidence = 'high';
  else if (gpuResult.confidence === 'high') confidence = 'medium';
  else if (gpu) confidence = 'low';

  return {
    gpu: gpuResult.score,
    cpu,
    vram,
    memory,
    overall,
    confidence,
    notes,
  };
}

export function hardwareSummary(profile: HardwareProfile): string {
  const gpu = primaryGpu(profile);
  const parts: string[] = [];
  if (profile.cpu) parts.push(`${profile.cpu.name}（${profile.cpu.cores} 核 / ${profile.cpu.logicalProcessors} 线程）`);
  if (gpu) parts.push(`${gpu.name}${gpu.vramBytes ? ` / ${(gpu.vramBytes / 1024 ** 3).toFixed(0)} GB 显存` : ''}`);
  if (profile.memory) parts.push(`${(profile.memory.totalBytes / 1024 ** 3).toFixed(0)} GB 内存`);
  return parts.join('，') || '硬件信息不可用';
}
