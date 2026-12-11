import type { SettingDefinition } from '../../types.js';

/**
 * Unreal Engine quality settings that every UE4/UE5 project exposes in
 * `GameUserSettings.ini`.
 *
 * These definitions describe the *format* of the key. They are not a promise
 * that a particular game honours them: writing additionally requires a
 * per-game whitelist entry verified on a real installation.
 */
export const UE_QUALITY_SECTION = '/Script/Engine.GameUserSettings';

const qualityTiers = {
  low: '0',
  medium: '1',
  high: '2',
  epic: '3',
} as const;

export const GENERIC_UE_SETTINGS: SettingDefinition[] = [
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.TextureQuality',
    label: '纹理质量',
    description: '贴图分辨率与流送等级，显存占用最敏感的项。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: false,
    source: 'UE GameUserSettings ScalabilityGroups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.ShadowQuality',
    label: '阴影质量',
    description: '阴影贴图分辨率与级联数量，偏 GPU 负载。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: false,
    source: 'UE GameUserSettings ScalabilityGroups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.PostProcessQuality',
    label: '后处理质量',
    description: '泛光、景深、曝光等后处理开销。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: false,
    source: 'UE GameUserSettings ScalabilityGroups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.EffectsQuality',
    label: '特效质量',
    description: '粒子与半透明特效的复杂度。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: false,
    source: 'UE GameUserSettings ScalabilityGroups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.ViewDistanceQuality',
    label: '视距',
    description: '远景细节与 LOD 切换距离。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: false,
    source: 'UE GameUserSettings ScalabilityGroups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.FoliageQuality',
    label: '植被质量',
    description: '植被密度与渲染距离。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: false,
    source: 'UE GameUserSettings ScalabilityGroups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.AntiAliasingQuality',
    label: '抗锯齿',
    description: '抗锯齿方法等级，部分游戏会忽略该项。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: true,
    source: 'UE GameUserSettings ScalabilityGroups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.ReflectionQuality',
    label: '反射质量',
    description: 'UE5 反射（Lumen 或 SSR）质量等级。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: true,
    source: 'UE5 scalability groups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.GlobalIlluminationQuality',
    label: '全局光照',
    description: 'UE5 Lumen 全局光照质量，改动开销较大。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: true,
    source: 'UE5 scalability groups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'sg.ShadingQuality',
    label: '着色质量',
    description: '材质着色复杂度（UE5）。',
    kind: 'int',
    min: 0,
    max: 3,
    tiers: qualityTiers,
    heuristic: true,
    source: 'UE5 scalability groups',
  },
  {
    section: UE_QUALITY_SECTION,
    key: 'FrameRateLimit',
    label: '帧率上限',
    description: '0 表示不限制；设为显示器刷新率附近通常最稳。',
    kind: 'float',
    min: 0,
    max: 1000,
    tiers: { low: '60', medium: '120', high: '0', epic: '0' },
    heuristic: false,
    source: 'UE GameUserSettings FrameRateLimit',
  },
];

export function settingId(setting: Pick<SettingDefinition, 'section' | 'key'>): string {
  return `${setting.section}::${setting.key}`;
}

export function findSetting(
  settings: SettingDefinition[],
  section: string,
  key: string,
): SettingDefinition | null {
  const sectionLower = section.toLowerCase();
  const keyLower = key.toLowerCase();
  return (
    settings.find(
      (setting) =>
        setting.section.toLowerCase() === sectionLower && setting.key.toLowerCase() === keyLower,
    ) ?? null
  );
}
