#!/bin/sh
# O2c 授权圈样片 · 一键重建（在 Git Bash 里运行）
set -e
LIB="C:/Users/lsx30/lemo-opuscar"
F="D:/画质调节助手/o2c-sample"
# core/render 只能出全屏 MP4（无 alpha）；PLAYWRIGHT_CHROME 指向本地下载的 chrome-headless-shell
export PLAYWRIGHT_CHROME="${PLAYWRIGHT_CHROME:-C:/Users/lsx30/lemo-tools/chrome-headless-shell-win64/chrome-headless-shell.exe}"
cd "$LIB"

# 1) style frames（先看静帧，再渲染）
node core/render/still.mjs "$F" 1.2 3.7 6.0 9.2 12.6 15.5 --out "$F/stills"

# 2) the film, 1920x1080 / 60fps
node core/render/video.mjs "$F" --fps 60 --workers 4 --out "$F/out/o2c-sample.mp4"

echo "done: $F/out/o2c-sample.mp4"
