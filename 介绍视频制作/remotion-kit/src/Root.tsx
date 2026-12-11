import React from "react";
import { Composition } from "remotion";
import { Demo } from "./Demo";
import { VIDEO } from "./theme";

/**
 * 所有 Composition 在这里注册。
 * 新视频直接复制 remotion-kit 目录，改这里的 Composition 即可。
 */
export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="Demo"
        component={Demo}
        durationInFrames={180}
        fps={VIDEO.fps}
        width={VIDEO.width}
        height={VIDEO.height}
      />
    </>
  );
};
