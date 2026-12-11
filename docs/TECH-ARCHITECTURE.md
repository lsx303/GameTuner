# 画质助手 · 技术与架构说明

> 用途：项目介绍、技术评审、现场演示  
> 版本：v0.2.0（Game Tuner）｜更新：2026-12-09

---

## 1. 一句话

**画质助手是一个面向 Windows 单机游戏的画质配置管理工具。**

它能自己找到游戏配置文件，读取并分析硬件与画质设置；通过“学习 + 试运行”确认游戏真正接受的参数；再在审批、备份、哈希校验和回滚保护下安全写入。

它有两种形态：

| 形态 | 入口 | 特点 |
| --- | --- | --- |
| **DSH 插件** | DeepSeek Harness 对话 + 面板 | 17 个 `game_*` 工具，嵌入 DSH |
| **独立桌面 App** | 「画质助手」窗口 | 自带界面与 agent，安装包**不依赖 DSH** |

三个使用入口：**面板点击**、**自然语言对话**、**CLI**。

---

## 2. 它解决什么问题

| 痛点 | 画质助手的做法 |
| --- | --- |
| 不知道配置文件在哪 | 本地探测 + 打分；不够时 Agent 联网研究，但**必须本地复核** |
| 不知道哪些键有效 | 让游戏自己改一次，观察它写了哪些键（学习） |
| 不敢改，怕坏 | 备份、哈希、原子替换、写入后复验、失败自动回滚 |
| 改完不知道有没有用 | 试运行：游戏退出后检查值是否被保留 |
| 参数名看不懂 | Agent 解释每一项的作用与取舍 |
| 平台太多 | 支持手动添加（GOG / Xbox / EA / 绿色版等） |

---

## 3. 技术栈

| 层面 | 技术 | 用途 |
| --- | --- | --- |
| 宿主（插件模式） | DeepSeek Harness `0.2.2-rc.5` | DSH agent、审批、Web 服务 |
| 插件框架 | Cordis `~4.1` | 生命周期、依赖注入、事件、槽位 |
| 语言 | TypeScript `5.9` / Node.js `24` | 核心、插件、App 服务 |
| 前端 | React `19` + Vite `7` | 面板、聊天、App 界面 |
| 测试 | Vitest `3.2` | **130 个**单元/集成测试 |
| 包管理 | pnpm `11` workspace | monorepo |
| App agent | 内置 `LocalChatAgent` + OpenAI 兼容接口 | 模型循环、工具、审批、历史 |
| 桌面外壳 | Edge `--app` 模式（MVP） | 独立窗口；后续可换 Electron/Tauri |
| 安装包 | Inno Setup 7 + 自带 `node.exe` | 23.9 MB 离线安装包 |
| 通信 | HTTP + SSE（App）/ stdio JSON-RPC（DSH SDK，仅旧路线） | 界面与后端 |
| 系统能力 | PowerShell CIM、Windows 文件 API | 硬件、进程、原子写入 |
| 存储 | JSON / JSONL | 计划、备份、学习、聊天、审计 |

---

## 4. 总体架构

```text
┌────────────────────────────────────────────────────────────────────┐
│ 展示层                                                              │
│  ├─ DSH 面板      packages/dsh-bundle/client.js（slot 注册，单文件） │
│  ├─ 桌面 App      apps/app（React 面板 + 聊天 + 审批卡片）            │
│  └─ 独立原型      apps/ui（Vite + mock 数据）                        │
├────────────────────────────────────────────────────────────────────┤
│ 接入层                                                              │
│  ├─ DSH Tools     packages/dsh-bundle/index.js（17 个 game_*）       │
│  ├─ 面板 API      /game-tuner/api（只读 + 预览 + 发现 + 确认 + 手动） │
│  ├─ App API       /api/*（chat / settings / learn / trial / events）  │
│  └─ CLI           packages/core/dist/cli.js                         │
├────────────────────────────────────────────────────────────────────┤
│ 能力层                                                              │
│  ├─ 硬件探测      CIM → HardwareProfile → 评分 / 瓶颈                │
│  ├─ 游戏发现      Steam / Epic 清单 + 手动添加 → UE 识别              │
│  ├─ 路径发现      本地探测 + 打分；Agent 联网研究 + 本地验证          │
│  ├─ 学习          游戏写入 diff → 候选键 → 分类                      │
│  ├─ 试运行        写入 → 游戏重启 → 保留 / 回写判定                   │
│  ├─ 推荐          三档预设、逐项理由（规则引擎，不预测 FPS）          │
│  └─ Agent         内置对话 agent（工具调用） + 只读研究 agent         │
├────────────────────────────────────────────────────────────────────┤
│ 安全执行层                                                          │
│  ├─ 授权          已验证白名单 或 已学习且未被拒绝的键                │
│  ├─ 路径安全      根目录内 / 非 UNC / 无符号链接 / realpath 一致      │
│  ├─ 事务          审批 → 备份 → 哈希 → 临时文件 → 原子替换 → 复验     │
│  └─ 回滚          失败自动恢复；用户可显式恢复备份                     │
├────────────────────────────────────────────────────────────────────┤
│ 数据层                                                              │
│  ├─ 配置知识      knowledge/games/*.json（白名单 + 匹配 + 证据）      │
│  ├─ 运行数据      %LOCALAPPDATA%\GameTuner（plans/backups/logs/...）  │
│  └─ App 运行时    安装目录 runtime\node.exe + chat/ + Edge 配置       │
└────────────────────────────────────────────────────────────────────┘
```

---

## 5. 两种运行方式

### 5.1 DSH 插件

```text
用户 ⇄ DSH 对话/面板
        │
        ├─ 17 个 game_* 工具（tools/pre-execute 审批）
        └─ /game-tuner/api（只读）
```

### 5.2 独立桌面 App（2A）

```text
Edge app 窗口
   │ HTTP + SSE
   ▼
安装目录\runtime\node.exe  apps/app/server.mjs
   ├─ /game-tuner/api ──► GameTunerService（读取/预览/学习/试运行）
   ├─ /api/chat        ──► LocalChatAgent（模型 + 17 工具 + 审批 + 历史）
   └─ /api/events      ──► SSE（文字、工具卡片、审批卡片）
```

安装包**不启动 DSH**、不生成 `dsh-home`；Node 运行时随包携带。

---

## 6. 核心能力

| 能力 | 说明 |
| --- | --- |
| 硬件识别 | CPU / GPU / 显存 / 内存 / 系统，独显优先 |
| 游戏扫描 | Steam 多库 + Epic 清单；UE4/UE5 识别 |
| 手动添加 | GOG / Xbox / EA / Ubisoft / 绿色版；只填安装目录即可 |
| 配置路径发现 | 本地探测 + 置信度；可联网研究；用户确认后写入 |
| 配置解析 | 无损 INI：编码、注释、顺序、缩进、重复键 |
| 自动学习 | 游戏自己写过的键 → 候选可调项 |
| 试运行 | 可回滚的写入实验；游戏保留=生效，回写=拒绝 |
| 三档预设 | 性能 / 均衡 / 画质；逐项理由，不预测 FPS |
| AI 助手 | 自然语言调用工具、解释、串联多步任务 |
| 安全写入 | 审批、备份、哈希、原子替换、复验、回滚 |
| 审计 | 每次操作/拒绝写入 `operations.jsonl` |

---

## 7. 两个关键设计

### 7.1 用“学习”替代人工白名单

```text
记录基线（快照全部键）
      │ 用户在游戏里改设置 → 退出
      ▼
完成学习（diff）
      │ 只把“游戏自己写入”的键记为 candidate，并按名称分类
      ▼
学习库：candidate → trial-pending → honored / rejected
```

写入授权有两条路：

1. **已验证白名单**（逐游戏、逐版本、逐键、带证据）；
2. **游戏自己写入过、被学习且未被拒绝**的键。

未学习的键仍然拒绝。这样既能覆盖白名单之外的游戏，又不会写游戏不认识的参数。

### 7.2 可回滚的写入事务

```text
预览：生成候选 + 前后 diff + 计划（30 分钟）
   ▼
应用：审批 → 游戏未运行 → 路径安全 → 原文件哈希 → 备份并校验
      → 临时文件 + 原子替换 → 复验（哈希/结构/值/未丢键）
   ▼
失败：自动恢复备份，返回失败原因
```

重复键策略：只拒绝修改“重复键所在 section”，其它 section 可编辑。

---

## 8. 安全模型

写入前强制检查：

| 检查 | 失败结果 |
| --- | --- |
| 计划存在、pending、未过期 | `PLAN_*` |
| 授权（白名单或学习键） | `PATH_REJECTED` |
| 游戏未运行 | `GAME_RUNNING` |
| 路径在配置根内、非 UNC、无符号链接 | `PATH_REJECTED` |
| 文件哈希 == 预览时 | `HASH_MISMATCH` |
| 候选哈希 / 可解析 / 未丢键 | `CANDIDATE_INVALID` |
| 备份写入并校验 | `BACKUP_FAILED` |
| 写入后复验 | `VERIFY_FAILED` → 自动恢复 |
| 自动恢复失败 | `ROLLBACK_FAILED` + 备份路径 |

审批：

- **DSH 插件**：`tools/pre-execute` 返回 `ask` → DSH 审批弹窗；
- **桌面 App 聊天**：内置 agent 发 `approval` 事件 → App 内审批卡片；
- **桌面 App 面板试运行**：窗口内 `confirm` + 服务端 `confirm:true`。

---

## 9. AI 设计

| 项 | 配置 |
| --- | --- |
| 模型 | 默认 `deepseek-chat`，任意 OpenAI 兼容模型 |
| 接口 | 默认 `https://api.deepseek.com/v1` |
| 密钥 | App 内「模型设置」，保存在 `%LOCALAPPDATA%\GameTuner\settings.json` |
| 工具 | 17 个 `game_*`（扫描、识别、读取、分析、预览、学习、试运行、手动添加…） |
| 研究 agent | 只读工具循环，预算 12 步 / 3 搜索 / 6 抓取 / 60 秒 / 1200 token |
| Web 兜底 | PCGamingWiki API → DuckDuckGo HTML |
| 审计 | 工具步骤、查询、URL、token 用量 |

**原则**：AI 负责判断与解释，确定性代码负责验证与执行；模型不能直接指定路径或绕过授权。

---

## 10. 工程质量

- **130 个测试 / 14 个文件**：INI、编码、路径、执行器、发现、Agent、Web 兜底、
  学习/试运行、知识库、推荐、手动添加。
- **构建链**：
  - `tsc` → core
  - `vite build` → App/原型
  - `Inno Setup` → 离线安装包（自带 `node.exe`）
- **真机验证**：
  - 硬件：RTX 5060 Laptop / Ryzen 7 H 255 / 32GB
  - 游戏：Epic《霍格沃茨之遗》，路径自动发现 75 分 high
  - 联网 Agent：3 次搜索 / 2 次抓取 / 22 步 / 48s
  - 学习：4 键 → 性能档 2→1 → 游戏保留 → honored；画质档预览 1→3
  - 离线包：安装、启动、聊天、工具调用、审批、升级、卸载全部通过
  - 手动添加：添加 → 列表 → 读配置 → 移除，全部通过

---

## 11. 部署与数据

```powershell
pnpm install
pnpm build:core
pnpm app:build
pnpm app:launch          # 开发运行
pnpm installer:build     # → dist/installer/GameTuner-Setup.exe
pnpm test                # 130 个测试
```

| 路径 | 内容 |
| --- | --- |
| `%LOCALAPPDATA%\Programs\GameTuner` | 默认安装目录（可自定义） |
| 安装目录 `runtime\node.exe` | 自带 Node 运行时 |
| `%LOCALAPPDATA%\GameTuner\settings.json` | 模型设置（Key 只存本机） |
| `%LOCALAPPDATA%\GameTuner\plans\` | 修改计划 |
| `%LOCALAPPDATA%\GameTuner\backups\` | 原始字节备份 |
| `%LOCALAPPDATA%\GameTuner\learning\` | 学习键与试运行记录 |
| `%LOCALAPPDATA%\GameTuner\chat\` | 聊天历史与界面记录 |
| `%LOCALAPPDATA%\GameTuner\logs\` | 审计日志 |

---

## 12. 已知边界

1. **配置范围**：只支持明文、可回写的配置文件；加密/二进制/注册表/云同步/反作弊不支持。
2. **引擎覆盖**：UE4/UE5；Unity、Source 需要独立 Adapter。
3. **多文件**：学习目前只盯 `GameUserSettings.ini`，`Engine.ini` 尚未纳入。
4. **自动化**：diff/verify 仍需点按，未做“游戏退出自动触发”。
5. **外壳**：Edge app 模式，尚无自有 exe（Electron/Tauri 未做）。
6. **AI 需联网**：离线安装 ≠ 离线推理；完全离线需接本地模型。
7. **HTTP API**：仅本机回环、无鉴权。
8. **UE5 未实测**；Xbox/Game Pass 的 `WindowsApps` 可能受 ACL 限制。

---

## 13. 5 分钟演示脚本

**准备**：打开「画质助手」，模型 Key 已配置。

1. **仪表盘（30s）**
   - 展示硬件评分与已识别游戏。
   - 一句话：“它先知道你的机器，再决定怎么调。”

2. **游戏库（60s）**
   - 霍格沃茨：路径已自动发现并确认。
   - 点「手动添加游戏」展示表单（不提交）：“没有清单的游戏也能接进来。”

3. **学习（60s）**
   - 画质优化 → 学习卡片：基线、4 个已学习键（honored）。
   - 解释：“这些键不是我猜的，是游戏自己写过的。”

4. **试运行（60s）**
   - 点「试运行：画质」→ 展示 1→3 的 diff。
   - **不写入**：“先预览，确认后才写；失败会自动恢复。”

5. **AI 助手（60s）**
   - “扫描我的游戏，并说明霍格沃茨的配置情况。”
   - 展示工具卡片、回答、审批卡片机制。

6. **安全收尾（30s）**
   - 未学习的键拒绝、游戏运行中不写、每次备份可回滚。

7. **结尾（30s）**
   - 安装包 23.9 MB，自带 Node，不依赖 DSH；
   - 下一步：多文件学习、自动验证、UE5 实测、自有窗口。

---

## 14. 术语表

| 术语 | 含义 |
| --- | --- |
| DSH | DeepSeek Harness，插件模式的宿主 |
| Cordis | DSH 的插件框架 |
| Slot | DSH 客户端的 UI 扩展点 |
| 内置 agent | `apps/app/chat-agent.mjs`，App 自己的模型循环 |
| 白名单 | 逐游戏、逐版本、逐键验证过的允许修改集合 |
| 学习键 | 游戏自身写入过、被工具观察到的键 |
| 试运行 | 写入 → 游戏重启 → 检查值是否保留 → 保留/回滚 |
| 预设 | 性能优先 / 均衡 / 画质优先 |
