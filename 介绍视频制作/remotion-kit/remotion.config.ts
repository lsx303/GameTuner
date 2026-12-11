import { Config } from "@remotion/cli/config";

// 输出统一为 1080p / 60fps，与 OBS 录屏对齐。
// 需要透明叠加层时，用 render 命令加 --codec=vp9 --pixel-format=yuva420p。
Config.setVideoImageFormat("png");
Config.setOverwriteOutput(true);
Config.setConcurrency(4);
