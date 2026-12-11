/**
 * 画质调节助手 · 视频设计系统
 * 所有 Remotion 片段共用这一套值，保证和 OBS 录屏、字幕、动画不割裂。
 */

export const VIDEO = {
  width: 1920,
  height: 1080,
  fps: 60,
} as const;

export const COLOR = {
  // 中性底：比纯黑暖一点，避免"廉价科技片"
  bg: "#0F1216",
  bgSoft: "#161B22",
  card: "#1C232C",
  cardBorder: "#2A3441",
  // 主文字
  text: "#E8EDF2",
  textDim: "#9AA7B4",
  textMute: "#64707D",
  // 强调：可写 / 生效 / 通过
  accent: "#4ADE80",
  accentSoft: "rgba(74, 222, 128, 0.14)",
  // 警示：拦截 / 拒绝 / 风险
  warn: "#F59E0B",
  warnSoft: "rgba(245, 158, 11, 0.14)",
  // 危险：失败 / 回滚
  danger: "#F87171",
} as const;

export const FONT = {
  // 中文用系统字体，避免字体文件缺失导致渲染差异
  sans: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif',
  mono: '"JetBrains Mono", "Cascadia Mono", "Consolas", monospace',
} as const;

export const RADIUS = {
  card: 16,
  chip: 8,
} as const;
