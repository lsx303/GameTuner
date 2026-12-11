# 画质助手桌面 App（路线 2A）

## 形态

```text
画质助手窗口（Edge app 模式；后续可换 Electron/Tauri）
├── 画质面板      复用 packages/dsh-bundle/client.js，走 /game-tuner/api
├── AI 助手       自绘聊天界面、工具卡片、审批卡片（HTTP + SSE）
└── 内置 agent    apps/app/chat-agent.mjs
                    模型调用 / 17 个 game_* 工具 / 审批 / 会话 / 历史
                    ↑ 直接在 Node 服务进程内运行，不启动 DSH
```

安装包自带 Node 运行时，**不需要预先安装 DeepSeek Harness**；AI 仍然需要联网调用
OpenAI 兼容的模型接口（默认 DeepSeek）。

## 目录

| 路径 | 作用 |
| --- | --- |
| `apps/app/chat-agent.mjs` | 项目内置 agent：模型循环、工具执行、审批、历史 |
| `apps/app/server.mjs` | 服务：静态 UI、面板 API、聊天 SSE、学习/试运行接口 |
| `apps/app/src/` | 画质面板（复用）+ 聊天界面 + 样式 |
| `packages/dsh-bundle/` | 17 个游戏工具与面板 API（App 内直接调用 `createToolDefinitions`） |
| `scripts/launch-app.mjs` | 启动服务 + Edge app 窗口；关窗即退出 |
| `scripts/build-installer.mjs` | 用 Inno Setup 生成安装包（含 `node.exe`） |
| `scripts/create-shortcut.ps1` | 开发期桌面快捷方式 |
| `scripts/make-icon.py` | 生成 App 图标（PNG/ICO） |

## 启动

```powershell
pnpm install
pnpm build:core           # core dist
pnpm app:build            # App UI
pnpm app:launch           # 打开画质助手窗口
```

模型 Key：打开「AI 助手 → 模型设置」直接填，保存后立即生效（写入
`%LOCALAPPDATA%\GameTuner\settings.json`）。也可用环境变量
`GAME_TUNER_LLM_API_KEY`（或 `DEEPSEEK_API_KEY`）作为后备；App 会读进程环境，
再回读 `HKCU\Environment`。

可选：`GAME_TUNER_LLM_BASE_URL`（默认 `https://api.deepseek.com/v1`）、
`GAME_TUNER_LLM_MODEL`（默认 `deepseek-chat`）。

## 自动学习 / 试运行

这是替代“手工白名单”的路径，只出现在桌面 App 的面板里（DSH 插件面板不显示）。

```text
记录基线（快照当前 INI）
   ↓  你在游戏里改一项画质，完全退出
完成学习（diff）：游戏自己写过的键 → 候选可调项
   ↓
试运行（性能/均衡/画质，最多 4 项）：备份 → 写入 → 校验
   ↓  启动游戏一次，退出
验证结果：值保留 → 已验证；被游戏改回 → 标记不支持并自动恢复备份
```

- 学习与试运行都只针对“游戏自己写过的键”，不猜参数；
- **写入授权**：已验证白名单 **或** 计划中的键全部已学习且未被游戏拒绝；
- 试运行写入仍需备份、哈希校验、游戏未运行、路径安全；
- 面板接口：`/api/learn`、`/api/learning`、`/api/trial/preview|apply|verify|rollback`。

## 手动添加游戏

游戏库 →「手动添加游戏」，适用于没有 Steam/Epic 清单的版本（GOG、Xbox/Game Pass、EA、
Ubisoft、绿色版等）：

- 必填：安装目录；
- 可选：可执行文件（必须在安装目录内）、配置目录；
- 识别仍基于本机证据（`.uproject`、exe、配置目录），手动项会标注“没有启动器清单校验”；
- 加入后可正常读取、学习、预览与试运行；
- 手动项带「移除手动添加」按钮，只移出游戏库，不删除游戏文件；
- 聊天也可以用 `game_add_manual_game` 添加。

## 安装包

```powershell
pnpm installer:build      # 需要 Inno Setup 6/7（ISCC.exe）
```

产物：`dist/installer/GameTuner-Setup.exe`（约 23.9 MB，**自带 Node 运行时**）。

- 按用户安装到 `%LOCALAPPDATA%\Programs\GameTuner`，不需要管理员；
- 创建桌面/开始菜单快捷方式、标准卸载器（设置 → 应用 可卸载）；
- 安装时写入 `launch.vbs`（隐藏控制台启动）；
- **不依赖 DSH / DeepSeek Harness**，安装与启动无需联网；
- **AI 需要联网**：首次使用前设置模型 Key，否则面板可用、聊天返回“未配置模型 Key”；
- 卸载会移除程序与快捷方式，`%LOCALAPPDATA%\GameTuner` 下的备份/学习记录保留；
- 升级时安装器会先结束正在运行的服务，再覆盖文件。

## 数据与隔离

- 聊天历史与界面记录：`%LOCALAPPDATA%\GameTuner\chat\`；
- 计划、备份、审计、学习记录：`%LOCALAPPDATA%\GameTuner\`（与插件模式共享）；
- 窗口配置与图标：安装目录 `runtime\edge-profile`、`runtime\icon.ico`；
- 安装包不写注册表环境变量，模型 Key 由用户自行 `setx`。

## 当前边界（MVP）

1. **外壳用 Edge app 模式**：独立窗口、自定义标题/图标，但 exe 仍是 `msedge.exe`；
   继续做自有窗口需要 Electron/Tauri。
2. **AI 依赖模型接口**：离线安装不等于离线推理；要完全离线 AI 需要接本地模型
   （Ollama 等），当前未实现。
3. **审批**：写入工具在聊天里弹 App 内审批卡片（允许一次/拒绝）；面板试运行使用
   窗口内确认。审批会随会话超时（5 分钟）自动拒绝。
4. **未学习的键仍然拒绝**，与插件模式一致。

## 排错

```powershell
# App 服务状态（含 runtime 路径、模型配置）
Invoke-RestMethod http://127.0.0.1:47831/api/status

# 面板 API 健康检查
Invoke-RestMethod http://127.0.0.1:47831/game-tuner/api/health
```

常见问题：

| 现象 | 处理 |
| --- | --- |
| 聊天提示“未配置模型 Key” | 设置 `GAME_TUNER_LLM_API_KEY` 或 `DEEPSEEK_API_KEY` 后重启 App |
| 端口被占用 | 关闭旧的 `node.exe`（命令行含 `server.mjs`）或设置 `GAME_TUNER_APP_PORT` |
| 窗口标题是 URL | 页面未加载：检查 `pnpm app:build` 与端口 |
| 安装升级失败 | 确认旧窗口已关闭（安装器会自动结束服务）；重试安装 |
