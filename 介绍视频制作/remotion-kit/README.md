# Remotion Kit · 可复用视频模板

画质调节助手演示视频的 Remotion 工程模板。以后做新视频，**直接复制整个 `remotion-kit` 目录**，改文案和 Composition 即可，不用重新配置环境。

## 环境状态（已装好，勿重复安装）

| 项 | 值 |
|---|---|
| Node | v22.23.4 |
| npm | 10.9.9 |
| Remotion | 4.0.549 |
| 全局 CLI | 已装，`remotion.cmd` 在 Node 安装目录下（当前在 PATH 里） |
| 本地依赖 | 已装在本目录 `node_modules/` |
| Chromium 内核 | 已下载（首次渲染会自动拉，约 131 MB，已缓存） |
| ffmpeg | `C:\Users\lsx30\.workbuddy\binaries\ffmpeg\ffmpeg.exe` |

> 注意：全局 CLI 装在 WorkBuddy 自带的 Node 目录里。如果以后 Node 版本目录变了，全局命令可能失效；**模板工程自己的 `node_modules/.bin/remotion` 永远可用**，这才是可靠的入口。

## 目录结构

```
remotion-kit/
├── package.json          # 依赖与脚本
├── remotion.config.ts    # 全局渲染配置（png 中间帧 / 覆盖输出 / 并发）
├── tsconfig.json
├── src/
│   ├── index.ts          # 入口
│   ├── Root.tsx          # 所有 Composition 注册处 ← 新视频改这里
│   ├── theme.ts          # 设计系统：尺寸、配色、字体、圆角
│   └── Demo.tsx          # 写法范例（确定性动画 + 错开入场）
└── out/                  # 渲染输出
```

## 常用命令

在本目录下执行：

```bash
# 打开可视化编辑器（实时预览、拖动时间轴）
./node_modules/.bin/remotion studio

# 渲染一张静帧，快速检查画面
./node_modules/.bin/remotion still Demo out/test.png --frame=30

# 渲染整段视频
./node_modules/.bin/remotion render Demo out/demo.mp4

# 渲染带透明通道的叠加层（叠在录屏上做标注用）
./node_modules/.bin/remotion render Demo out/demo-alpha.webm \
  --codec=vp9 --pixel-format=yuva420p

# 自定义尺寸/帧率渲染（对齐录屏的 2560x1600 时）
./node_modules/.bin/remotion render Demo out/demo.mp4 \
  --width=2560 --height=1600 --fps=60
```

也可用 `npm run studio` / `npm run render -- Demo out/demo.mp4`。

## 复用步骤

1. 复制整个 `remotion-kit` 目录，改名（如 `film-2027/`）
2. 进目录 `npm install`（通常秒完成，有缓存）
3. 在 `src/Root.tsx` 注册新的 Composition
4. 保留 `theme.ts` 的配色体系；新片子换主题时只改这一处
5. 素材放 `public/`，代码里用 `staticFile()` 引用

## 写代码的三条硬规则

1. **画面只由 `frame` 决定**：不用 `Math.random`、`Date.now`、`setTimeout`、CSS animation。否则每次渲染结果不同，多段拼接会闪。
2. **布局从 `useVideoConfig()` 推导**：不写死 1920/1080，换尺寸自动适配。
3. **字体走系统字体栈**（见 `theme.ts`），避免字体文件缺失导致渲染差异。

## 本项目的素材对接

- 录屏素材：`../素材/`（2560×1600 / 60fps）
- 鲸鱼娘透明底：`../素材/鲸鱼娘_说话_透明底_循环10s.webm`（720×720 / 24fps，VP9 带 alpha）
- 叠加层导出后，用 ffmpeg `overlay` + `enable='between(t,start,end)'` 按时间轴合成
- 设计规范与分镜见 `../../docs/VIDEO_PRODUCTION_SPEC.md`
