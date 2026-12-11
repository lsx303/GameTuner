import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { COLOR, FONT, RADIUS } from "./theme";

/**
 * 演示用 Composition：验证管线能跑通，同时作为写法范例。
 * 特性：
 *  - 画面完全由 frame 决定（确定性，不使用 Math.random / Date.now）
 *  - 布局从 useVideoConfig 推导，不写死像素
 *  - 一个 2–4 音动机式的入场节奏，而不是所有元素一起淡入
 */
export const Demo: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();

  // 入场曲线：每个元素错开 6 帧，避免"全体一起淡入"的默认味
  const enter = (delay: number) =>
    interpolate(frame, [delay, delay + 14], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

  const titleIn = enter(0);
  const cardIn = enter(10);
  const barIn = enter(20);

  return (
    <AbsoluteFill style={{ background: COLOR.bg, fontFamily: FONT.sans }}>
      {/* 顶部细线，跟随入场横向展开 */}
      <div
        style={{
          position: "absolute",
          top: height * 0.16,
          left: width * 0.1,
          height: 2,
          width: `${titleIn * 80}%`,
          background: COLOR.accent,
          opacity: 0.6,
        }}
      />

      <div
        style={{
          position: "absolute",
          top: height * 0.22,
          left: width * 0.1,
          right: width * 0.1,
          opacity: titleIn,
          transform: `translateY(${(1 - titleIn) * 24}px)`,
        }}
      >
        <div style={{ fontSize: 64, fontWeight: 700, color: COLOR.text, letterSpacing: 2 }}>
          Remotion Kit 已就绪
        </div>
        <div style={{ fontSize: 28, color: COLOR.textDim, marginTop: 16 }}>
          这个工程可以复制到任何新视频里复用
        </div>
      </div>

      {/* 卡片 */}
      <div
        style={{
          position: "absolute",
          top: height * 0.45,
          left: width * 0.1,
          width: width * 0.48,
          padding: 32,
          borderRadius: RADIUS.card,
          background: COLOR.card,
          border: `1px solid ${COLOR.cardBorder}`,
          opacity: cardIn,
          transform: `translateY(${(1 - cardIn) * 32}px)`,
        }}
      >
        <div style={{ fontSize: 24, color: COLOR.textDim, marginBottom: 12 }}>授权范围内</div>
        <div style={{ fontSize: 40, color: COLOR.accent, fontWeight: 600 }}>已学习 · 可写</div>
      </div>

      {/* 进度条：演示"由 frame 驱动"的连续运动 */}
      <div
        style={{
          position: "absolute",
          bottom: height * 0.12,
          left: width * 0.1,
          right: width * 0.1,
          height: 8,
          borderRadius: 4,
          background: COLOR.bgSoft,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            height: "100%",
            width: `${barIn * 100}%`,
            background: `linear-gradient(90deg, ${COLOR.accent}, ${COLOR.warn})`,
          }}
        />
      </div>

      <div
        style={{
          position: "absolute",
          bottom: height * 0.06,
          left: width * 0.1,
          fontSize: 20,
          color: COLOR.textMute,
          fontFamily: FONT.mono,
        }}
      >
        {String(frame).padStart(4, "0")}f / {fps}fps
      </div>
    </AbsoluteFill>
  );
};
