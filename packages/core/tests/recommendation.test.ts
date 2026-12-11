import { describe, expect, it } from 'vitest';
import type { HardwareProfile, PatchOperation, SettingDefinition } from '../src/types.js';
import {
  primaryGpu,
  scoreCpu,
  scoreGpu,
  scoreHardware,
  scoreMemory,
  scoreVram,
  tierIndex,
} from '../src/recommendation/score.js';
import { buildOperations, chooseTier } from '../src/recommendation/presets.js';
import { analyzeGame } from '../src/recommendation/analyze.js';
import { GENERIC_UE_SETTINGS, UE_QUALITY_SECTION } from '../src/adapters/unreal/settings-catalog.js';

function hardware(overrides: Partial<HardwareProfile> = {}): HardwareProfile {
  return {
    capturedAt: '2026-01-01T00:00:00.000Z',
    source: 'cim',
    cpu: { name: 'AMD Ryzen 7 7800X3D', cores: 8, logicalProcessors: 16, maxClockMhz: 4200 },
    gpus: [
      {
        name: 'NVIDIA GeForce RTX 4070',
        vendor: 'NVIDIA',
        vramBytes: 12 * 1024 ** 3,
        driverVersion: '1.0',
      },
    ],
    memory: { totalBytes: 32 * 1024 ** 3, availableBytes: 20 * 1024 ** 3 },
    os: null,
    warnings: [],
    ...overrides,
  };
}

describe('hardware scoring', () => {
  it('scores a known GPU from the table', () => {
    const gpu = primaryGpu(hardware());
    const result = scoreGpu(gpu);
    expect(result.score).toBe(76);
    expect(result.confidence).toBe('high');
  });

  it('falls back to a neutral score for an unknown GPU', () => {
    const result = scoreGpu({
      name: 'Mystery Graphics 9000',
      vendor: 'Unknown',
      vramBytes: null,
      driverVersion: null,
    });
    expect(result.score).toBe(50);
    expect(result.confidence).toBe('low');
  });

  it('scores VRAM, CPU and memory', () => {
    expect(scoreVram(primaryGpu(hardware()))).toBe(86);
    expect(scoreCpu(hardware())).toBeGreaterThan(70);
    expect(scoreMemory(hardware())).toBe(90);
  });

  it('reports overall score and confidence', () => {
    const score = scoreHardware(hardware());
    expect(score.overall).not.toBeNull();
    expect(score.overall).toBeGreaterThan(60);
    expect(score.confidence).toBe('high');
  });

  it('keeps confidence low when VRAM is unknown', () => {
    const profile = hardware({
      gpus: [{ name: 'NVIDIA GeForce RTX 4070', vendor: 'NVIDIA', vramBytes: null, driverVersion: null }],
    });
    expect(scoreHardware(profile).confidence).toBe('medium');
  });
});

describe('presets', () => {
  const score = scoreHardware(hardware());
  const setting = (key: string): SettingDefinition =>
    GENERIC_UE_SETTINGS.find((entry) => entry.key === key) as SettingDefinition;

  it('lowers quality for performance and raises it for quality', () => {
    const perf = chooseTier(setting('sg.ShadowQuality'), 'performance', score)!;
    const quality = chooseTier(setting('sg.ShadowQuality'), 'quality', score)!;
    expect(tierIndex(perf)).toBeLessThan(tierIndex(quality));
  });

  it('caps texture quality when VRAM is unknown', () => {
    const unknownVram = scoreHardware(
      hardware({
        gpus: [{ name: 'NVIDIA GeForce RTX 4090', vendor: 'NVIDIA', vramBytes: null, driverVersion: null }],
      }),
    );
    const tier = chooseTier(setting('sg.TextureQuality'), 'quality', unknownVram)!;
    expect(tierIndex(tier)).toBeLessThanOrEqual(tierIndex('high'));
  });

  it('builds operations only for keys already present', () => {
    const current = {
      [`${UE_QUALITY_SECTION}::sg.TextureQuality`]: '3',
      [`${UE_QUALITY_SECTION}::FrameRateLimit`]: '0.000000',
    };
    const { operations, skipped } = buildOperations(GENERIC_UE_SETTINGS, current, 'balanced', score);
    expect(operations.every((operation) => current[`${operation.section}::${operation.key}`] !== undefined)).toBe(true);
    expect(skipped.some((entry) => entry.reason.includes('不新增'))).toBe(true);
    expect(operations.find((operation) => operation.key === 'FrameRateLimit')?.after).toBe('120');
  });

  it('skips unchanged values', () => {
    const current = { [`${UE_QUALITY_SECTION}::sg.TextureQuality`]: '2' };
    const { operations } = buildOperations(GENERIC_UE_SETTINGS, current, 'balanced', score);
    expect(operations.find((operation) => operation.key === 'sg.TextureQuality')).toBeUndefined();
  });

  it('produces an explanation for every operation', () => {
    const current = { [`${UE_QUALITY_SECTION}::sg.ShadowQuality`]: '3' };
    const { operations } = buildOperations(GENERIC_UE_SETTINGS, current, 'performance', score);
    expect(operations[0]?.reason).toContain('显卡评分');
  });
});

describe('analysis', () => {
  it('names a bottleneck and refuses to promise FPS', () => {
    const analysis = analyzeGame({
      game: {
        id: 'g',
        name: 'G',
        engine: 'unreal5',
        engineVersion: '5.3',
        installDir: 'C:\\G',
        executable: null,
        projectName: 'G',
        appId: null,
        configRoots: [],
        discoveredBy: ['steam'],
        evidence: [],
        verifiedConfig: false,
        warnings: [],
      },
      settings: GENERIC_UE_SETTINGS,
      currentValues: {
        [`${UE_QUALITY_SECTION}::sg.ShadowQuality`]: '3',
        [`${UE_QUALITY_SECTION}::sg.TextureQuality`]: '2',
      },
      hardware: hardware(),
      preset: 'balanced',
    });

    expect(analysis.uncertainty.join(' ')).toContain('不会预测具体 FPS');
    expect(analysis.settingsMatches.length).toBeGreaterThan(0);
    expect(analysis.bottleneck.component).not.toBe('unknown');
  });

  it('treats a low-end GPU as the bottleneck', () => {
    const analysis = analyzeGame({
      game: {
        id: 'g',
        name: 'G',
        engine: 'unreal5',
        engineVersion: '5.3',
        installDir: 'C:\\G',
        executable: null,
        projectName: 'G',
        appId: null,
        configRoots: [],
        discoveredBy: ['steam'],
        evidence: [],
        verifiedConfig: false,
        warnings: [],
      },
      settings: GENERIC_UE_SETTINGS,
      currentValues: {},
      hardware: hardware({
        gpus: [{ name: 'Intel UHD Graphics 630', vendor: 'Intel', vramBytes: null, driverVersion: null }],
      }),
    });
    expect(analysis.bottleneck.component).toBe('gpu');
  });
});

describe('operation model', () => {
  it('keeps before values so the UI can render a diff', () => {
    const operation: PatchOperation = {
      section: UE_QUALITY_SECTION,
      key: 'sg.ShadowQuality',
      before: '3',
      after: '1',
      reason: 'test',
    };
    expect(operation.before).not.toBe(operation.after);
  });
});
