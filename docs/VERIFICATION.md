# 验证记录

验证环境：

- Windows 11（10.0.26300）
- Node 24.21.0（开发机；安装包自带同一运行时）
- DSH 0.2.2-rc.5 Desktop（仅插件模式使用，`http://127.0.0.1:53632`）

## 0. 离线安装包（2A）

```text
pnpm installer:build
→ dist/installer/GameTuner-Setup.exe（23.87 MB，含 runtime\node.exe）

静默安装 → 安装目录、桌面/开始菜单快捷方式、卸载项、launch.vbs 全部生成
启动      → runtime\node.exe 运行 server.mjs
/api/status → ready=true, provider=openai-compatible, runtime=<安装目录>\runtime\node.exe
聊天       → “扫描一下我电脑上的游戏…” 触发 game_scan_installed + game_identify，
             返回霍格沃茨路径与风险提示
升级       → 应用运行中直接覆盖安装成功（安装器先结束旧服务）
卸载       → 安装目录、快捷方式、卸载项全部移除，数据目录保留
```

安装包不依赖 DSH，也没有生成 `runtime/dsh-home`；AI 仍通过 OpenAI 兼容接口联网。

## 1. 单元测试

```text
$ pnpm --filter @game-tuner/core test
 Test Files  13 passed (13)
      Tests  127 passed (127)
```

覆盖：

- INI：CRLF/LF/无尾换行往返、注释/顺序/缩进/分隔符保留、重复键、未知行、数组操作、
  缺失键拒绝新增、显式插入；
- 编码：UTF-8 / UTF-8 BOM / UTF-16LE / UTF-16BE 往返、ANSI 拒绝、奇数字节拒绝；
- 路径：根目录包含、兄弟目录、UNC 拒绝、junction 逃逸拒绝；
- 执行器：成功应用、审批拒绝、审批不可用、游戏运行中、哈希变化、计划过期、
  候选篡改、路径越界、计划不存在、重复应用、无临时文件残留；
- 恢复：原始字节恢复、游戏运行中拒绝、备份哈希被篡改拒绝；
- 发现：VDF 解析、Steam 清单、缺失安装跳过、UE 识别（uproject / IoStore / 仅 .pak 不猜）、
  配置目录只返回已存在目录、身份与证据；
- 知识库：条目校验、验证缺证据降级、AppID/EXE/项目名匹配、版本不匹配、重复 id；
- 推荐：GPU 分档、未知型号中性分、显存/CPU/内存评分、三档预设、只改已存在键、
  不改相同值、每项有理由；
- 服务：扫描→读取→预览→应用→恢复全链路，以及未验证/未适配/运行中拒绝。
- 配置发现：本地探测、结构验证打分、越界/编码拒绝、模板扩展、候选去重、服务层
  发现/确认/强制 Agent/Provider 失败降级。
- Agent：提交假设、步数预算、Provider 失败、提示注入不触发工具、路径与网络守卫、
  搜索预算、无写工具、web-first 指令、搜索+抓取后提交。
- Web 兜底：PCGamingWiki 解析、DuckDuckGo 解析、API 失败时回退、无 Key 默认公共端口、显式关闭。
- 学习/试运行：游戏写入键的 diff 与分类、未学习键拒绝、试运行写入、游戏保留→已验证、
  游戏回写→拒绝并自动恢复备份、重复键在其它 section 时仍可编辑、显式回滚。

## 6. 配置自动发现（真实游戏）

```text
$ node packages/core/dist/cli.js discover epic:fa42... --no-web
best  C:\Users\...\AppData\Local\HogwartsLegacy\Saved\Config\WindowsNoEditor\GameUserSettings.ini
      confidence 75  grade high  duration 321ms
evidence  标准 Saved/Config 布局；路径包含项目名；含 GameUserSettings section；7 天内写入
候选  Engine.ini 65（medium）、Input.ini 65（medium）
notes  已禁用联网研究；本地已找到高置信配置，未调用 Agent
```

DSH 内通过 `game_discover_config` 调用同一路径：16ms 返回，结果一致。
收紧扫描范围后，不再把 `%LOCALAPPDATA%` 下其他应用（Epic 启动器、Unreal 编辑器）
的 INI 纳入候选。

### 联网 Agent（真实 Key，2026-12-07）

模型：`deepseek-chat`（OpenAI 兼容端点），Key 来自用户环境变量。

```text
# DSH 面板接口：forceAgent + webFirst
POST /game-tuner/api/games/<id>/discover {"allowWeb":true,"forceAgent":true,"webFirst":true}
→ usedAgent=true  degraded=false  duration=48.5s  best=75 high
  queries 3（全部成功）  fetches 2  steps 22
  tokens input 26084 / output 1065
  run verdict=found，Agent 候选通过本地验证 1 个

# CLI（同样的公共搜索兜底）
discover --web-first --force
→ 20 步、4 次查询、3 次抓取、59.7s，best=75 high
```

过程中 DSH 配置的搜索 provider（本地 Magpie 网关 `127.0.0.1:3425`）不可用
（进程未运行、`MAGPIE_GATEWAY_KEY` 未设置），`ctx.web.search` 失败后自动回退到
PCGamingWiki MediaWiki API 与 DuckDuckGo HTML，搜索步骤恢复为成功；网页抓取走
http provider 正常。

## 2. 真实硬件探测

```text
$ node packages/core/dist/cli.js hardware
CPU   AMD Ryzen 7 H 255 w/ Radeon 780M Graphics（8 核 / 16 线程）
GPU   NVIDIA GeForce RTX 5060 Laptop GPU（7.96 GB，驱动 32.0.16.1742）
      + AMD Radeon 780M（集显，已被识别但评分使用独显）
内存  31.3 GB（可用 19.6 GB）
系统  Windows 11
```

结论：CIM 探测、独显优先、显存读取（注册表 `qwMemorySize`）均可用。

## 3. 真实游戏发现

```text
$ node packages/core/dist/cli.js scan --refresh
epic:fa4240e57a3c46b39f169041b7811293  霍格沃茨之遗
  installDir  D:\Game\HogwartsLegacy
  executable  ...\Phoenix\Binaries\Win64\HogwartsLegacy.exe
  configRoot  C:\Users\...\AppData\Local\HogwartsLegacy\Saved\Config\WindowsNoEditor
  engine      unknown（无 .uproject，可执行文件无版本资源）
```

结论：Epic 清单读取、显示名合并（GUID → 中文名）、配置目录定位可用。
**引擎版本未能确定，因此写入被白名单门槛拒绝**——这是预期行为。

## 4. 真实配置只读解析

```text
$ node packages/core/dist/cli.js profile epic:fa4240...
encoding  utf-8
values    /Script/Phoenix.PhoenixGameSettings::* 等 100+ 项
warnings  检测到重复键：LastCPUBenchmarkSteps / LastGPUBenchmarkSteps（第 118–126 行）
```

结论：真实游戏 INI 可解析；重复键被检测并阻止写入；该游戏使用自有 section，
通用 UE 键不匹配，因此不会生成修改。

## 5. DSH 集成（2B 阶段记录，App 已改为 2A 内置 agent）

> 以下 SDK 桥接记录保留作为历史；当前桌面 App 不再启动 DSH，改用
> `apps/app/chat-agent.mjs`，验证见第 0 节。

- `plugin_manager install_bundle` → `application: applied`
- 工具注册：11 个 `game_*`（会话工具列表已出现）
- 审批钩子：`game_apply_patch` / `game_restore_backup` 返回 `ask`
- HTTP API：

```text
GET http://127.0.0.1:53632/game-tuner/api/health
200 {"ok":true,"plugin":"game-tuner","dataDir":"C:\\Users\\...\\AppData\\Local\\GameTuner"}
```

- 实际工具调用：

```text
game_scan_installed(refresh=true) → 1 款游戏（霍格沃茨之遗）
game_get_supported_settings(...)  → 11 个通用 UE 键 + whitelistStatus.matched=false
game_preview_patch(...)           → writeAllowed=false，拒绝写入
game_discover_config(allowWeb=false) → best 75 high，3 个候选，16ms
```

- 配置发现 HTTP 接口：

```text
POST /game-tuner/api/games/<id>/discover {"allowWeb":false}
  → 202 {"jobId":"job-81ee…","status":"running"}
GET  /game-tuner/api/discover-jobs/<jobId>
  → {"status":"done","result":{"best":{"confidence":75,"grade":"high"},"usedAgent":false}}
GET  /game-tuner/api/games/<id>/config-paths
  → {"candidates":[…3],"verifiedPath":null}
```

## 6.5 客户端模块冒烟测试

```text
$ node scripts/client-smoke.mjs
ok - client registers exactly one module
ok - module id equals the package name
ok - module exposes a factory
ok - client injects slots
ok - registers a sidebar action
ok - registers a frame-wide panel
ok - every registration is a component
ok - launcher renders its label / icon
ok - panel renders brand, tab bar, all six tabs, read-only footer
client smoke test passed
```

这验证了客户端模块能被模块加载器识别、注册到 `sidebar.footer.action` 与
`shell.overlay`、并且两个组件都能渲染（SSR 静态渲染，React 19）。

## 6.7 桌面 App（路线 2B）

```text
# 1) 直接驱动隐藏 SDK runtime
node scripts/sdk-probe.mjs "只回答两个字：收到"
→ initialize ok（deepseek-harness-sdk-runtime）
→ assistant/message "收到" → turn/end → idle → exit 0

# 2) 带游戏工具的 SDK profile
node scripts/sdk-probe.mjs "调用 game_scan_installed..." 
→ tool-call game_scan_installed
→ "找到 1 款游戏：霍格沃茨之遗（Epic）"

# 3) App 服务 + 聊天 + 面板
GET  http://127.0.0.1:47831/            → 200，title=画质助手
GET  /api/status                        → hasKey=true model=deepseek-chat missingRuntime=false
GET  /game-tuner/api/health             → 200
POST /api/chat "调用 game_identify…"     → 队列受理
     → assistant tool-call game_identify
     → 中文回答（引擎版本 unknown、配置目录 …\HogwartsLegacy\Saved\Config\WindowsNoEditor）
     → turn-end → idle
Edge app 窗口标题：画质助手
```

审批桥接（真实 SDK 请求）：

```text
POST /api/chat "调用 game_apply_patch，planId=test-123"
→ assistant tool-call game_apply_patch
→ approval/request（req_…，tool=game_apply_patch）
→ POST /api/approval {approvalId: req_…, outcome: allowed-once} → {"ok":true}
→ 工具执行 → PLAN_NOT_FOUND
→ 助手解释：需要先 game_preview_patch 生成计划
```

结论：2B 的“自绘界面 + 隐藏 DSH agent”闭环可用；面板与聊天共享同一套 core/工具，
审批请求能够被 App 接管并回传。

学习接口（真实游戏，只读快照）：

```text
POST /api/learn {gameId, action:"snapshot"}
→ {"ok":true,"keys":138,"hash":"d5067b4e…"}
POST /api/learn {gameId, action:"diff"}
→ changes=0（尚未在游戏内改设置）
```

单元测试里已用临时游戏完整验证：学习键 → 试运行写入 → 游戏保留（honored）→
游戏回写（rejected + 自动恢复备份）→ 显式回滚；重复键在未修改 section 时不再阻断。

真实游戏（霍格沃茨之遗）：学习到 4 个键后，面板试运行性能档（2→1），启动游戏并退出后
`verifyTrial` 判定 4 项全部 honored（游戏保留了 1），trial 状态 honored；随后画质档预览
（1→3）返回 `writeAllowed=true` 与 4 项计划。说明“学习 → 写入 → 游戏保留 → 验证”闭环
已在真实游戏上跑通。

## 7. 未验证 / 已知限制

- **Web App 的视觉呈现未人工确认**：当前环境没有浏览器控制工具，无法截图；已确认的
  是客户端模块被 DSH 接受、插件激活成功、槽位注册与组件渲染通过冒烟测试。
- **没有真实游戏的已验证白名单**：`knowledge/games/example-ue5-game.json` 是模板，
  `verified: false`。因此真实写入路径只在临时测试目录里端到端跑通过。
- **审批弹窗的实际交互未验证**：本会话审批策略为“完全权限”，`ask` 不会弹窗。
- **未在 UE5 游戏上实测**：本机只有一款 UE4 游戏（霍格沃茨之遗）。
- **HTTP API 无鉴权**：只读，但同机进程可访问（见 `SECURITY.md`）。
- **已安装模块的代码缓存**：更新插件代码后需要重启 DSH 才会加载新的 JS 模块。
- **Agent 联网研究已用真实 Key 验证**（2026-12-07）：模型调用、web-first、搜索、
  抓取、本地复核、审计全部跑通。DSH 自带搜索 provider 不可用时使用公共兜底。
- **桌面 App 目前是 Edge app 模式**：独立窗口与标题/图标已就位，但 exe 仍是
  `msedge.exe`，安装包与自有 exe 需要后续 Electron/Tauri 外壳。
- **App 内审批卡片已验证桥接**：allowed-once 能回传并驱动工具执行；因为霍格沃茨没有
  可写白名单，尚未在“真实可写计划”上走完整的备份/写入/回滚。
- **分层提问（user-question）暂自动取消**：App 还没有问答卡片。
- **自动发现不是全盘搜索**：只读安装目录、项目目录、`Documents\My Games` 与已确认
  配置根；非标准目录需要联网模式产生模板，或用户手动指定并确认。

## 8. 复现步骤

```powershell
pnpm --filter @game-tuner/core test
node packages/core/dist/cli.js hardware
node packages/core/dist/cli.js scan --refresh
node packages/core/dist/cli.js profile <gameId>
```

DSH 内验证：让助手调用 `game_scan_installed`、`game_list_running`、
`game_preview_patch`，或打开左侧栏「画质调节」面板。
