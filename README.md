# Game Tuner · 画质调节助手

面向 Windows 单机游戏的画质配置管理工具，首发支持 **Unreal Engine 4 / 5**。
提供两种形态：

- **DSH 插件**：内嵌面板（仪表盘 / 游戏库 / 画质优化 / AI 分析 / 配置管理 / 性能监控）
  + 17 个 `game_*` 工具，供 DSH 助手调用；
- **独立桌面 App**：自绘界面 + **项目内置 agent**，不需要安装 DeepSeek Harness，
  安装包自带 Node 运行时，离线可装可用。

> **默认只读。** 写入需要：计划中的键要么来自已验证白名单，要么由游戏自身写入并被学习过
> （且未被游戏拒绝），再加上用户审批、备份、哈希校验、路径检查与游戏未运行检查。
> 任一条不满足都会拒绝。

## 当前状态

| 能力 | 状态 |
| --- | --- |
| pnpm monorepo / TypeScript 工程 | ✅ |
| 无损 INI 解析（UTF-8 / BOM / UTF-16，往返一致） | ✅ 单元测试 |
| 硬件探测（CIM：CPU / GPU / 显存 / 内存 / 系统） | ✅ 本机实测 |
| Steam / Epic 游戏发现 + UE4/UE5 识别 | ✅ 本机实测（Epic） |
| 配置定位与只读解析 | ✅ 本机实测（《霍格沃茨之遗》） |
| 配置路径自动发现（本地探测 + 打分） | ✅ 本机实测：75 分 high，16ms |
| 自带 Agent 的联网配置研究（可选 Key） | ✅ 真实 Key 联网已验证：3 次搜索 / 2 次抓取 / 48s |
| 三档预设、硬件评分、瓶颈分析 | ✅ 单元测试 |
| 审批 / 备份 / 哈希 / 原子写入 / 校验 / 回滚 | ✅ 单元测试（含拒绝路径） |
| DSH 工具注册（17 个）与审批钩子 | ✅ 已安装并调用 |
| DSH 内嵌 Web App（`shell.overlay` + `sidebar.footer.action`） | ✅ 已注册；视觉待人工确认 |
| 独立桌面 App（自绘界面 + 内置 agent） | ✅ 可用；安装包 23.9 MB，自带 Node，不依赖 DSH |
| 自动学习 + 试运行（替代手工白名单） | ✅ 霍格沃茨真机：学习 4 键 → 性能档 → honored |
| 手动添加游戏（GOG / Xbox / EA / 绿色版） | ✅ 面板表单 + `game_add_manual_game` 工具 |
| 真实游戏的已验证白名单 | ⬜ 未提供（写入改由“学习到的键”授权） |
| PresentMon 性能采集 | ⬜ v0.3 |

写入授权现在有两条路：已验证白名单，或“游戏自己写入过、被学习且未被拒绝”的键；
两条都不满足才会拒绝。

## 快速开始

```powershell
corepack enable
pnpm install

# 单元测试（127 个）
pnpm test

# 客户端模块冒烟测试（槽位注册 + 组件渲染）
pnpm test:client

# 构建核心包与独立 UI 原型
pnpm build

# 独立 UI 原型（使用内置演示数据）
pnpm dev:ui      # http://127.0.0.1:4173
```

命令行（只读为主，写操作需 `--approve`）：

```powershell
node packages/core/dist/cli.js hardware
node packages/core/dist/cli.js scan --refresh
node packages/core/dist/cli.js profile <gameId>
node packages/core/dist/cli.js analyze <gameId>
node packages/core/dist/cli.js preview <gameId> --preset balanced

# 自动查找配置路径（默认允许联网；--no-web 只做本地）
node packages/core/dist/cli.js discover <gameId> [--no-web]
node packages/core/dist/cli.js confirm <gameId> <path>

# 独立桌面 App（画质面板 + 内置 AI 助手，无需 DSH）
pnpm app:build
pnpm app:launch
# 打开后：AI 助手 → 模型设置 → 填 Key → 保存并应用（立即生效）

# 生成安装包（需要 Inno Setup）
pnpm installer:build     # → dist/installer/GameTuner-Setup.exe（约 23.9 MB）
```

## 在 DSH 中安装

```text
Plugins → Add plugin → 选择 D:\画质调节助手\packages\dsh-bundle
```

安装后：

- 工具列表出现 11 个 `game_*` 工具（新会话生效）；
- 左侧栏底部出现「◎ 画质调节」，点击打开面板；
- 面板数据来自 `GET /game-tuner/api/*`（只读，无写入接口）。

详细步骤、验证方法与排错见 [`docs/INSTALLATION.md`](docs/INSTALLATION.md)。

## 工程结构

```text
packages/core/          # 解析、发现、识别、推荐、安全执行器、Agent 循环、CLI
packages/dsh-bundle/    # DSH 插件：index.js（工具+HTTP）、api.js、client.js（Web UI）
packages/dsh-agent/     # 旧 SDK 路线的单文件工具包（App 已不使用）
apps/ui/                # React + Vite 独立原型（复用同一份 UI 组件）
apps/app/               # 桌面 App：服务、chat-agent、聊天界面、面板宿主
knowledge/              # 按游戏/版本区分的白名单、引擎与硬件说明
profile/                # DSH Profile 模板（仅插件模式）
scripts/                # 打包、安装器、启动器、图标、探针
docs/                   # 架构、安装、安全、桌面 App、路线图、验证记录
```

## 文档

- [技术与架构说明](docs/TECH-ARCHITECTURE.md) — 介绍/演示用：技术栈、架构图、关键链路、安全模型
- [架构](docs/ARCHITECTURE.md) — 分层、数据流、关键类型与决策
- [安装](docs/INSTALLATION.md) — 本地开发、DSH 安装、验证、排错
- [安全](docs/SECURITY.md) — 威胁模型、写入流程、被拒绝的情况、已知限制
- [路线图](docs/ROADMAP.md) — v0.2 / v0.3 / v0.4 计划
- [验证记录](docs/VERIFICATION.md) — 本机真实环境跑通的证据与未验证项
- [桌面 App](docs/DESKTOP-APP.md) — 内置 agent、安装包、启动与边界
- [自带 Agent 的配置自动发现方案](docs/AGENT-DISCOVERY-PLAN.md) — 已实施（v0.2）
