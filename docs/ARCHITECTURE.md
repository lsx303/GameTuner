# 架构

## 分层

```text
┌─────────────────────────────────────────────────────────────┐
│ App 展示层   apps/ui (React+Vite) / packages/dsh-bundle/client.js │
│              dashboard · library · optimizer · analysis · config │
├─────────────────────────────────────────────────────────────┤
│ 接口层       DSH tools (game_*) · HTTP API (/game-tuner/api)     │
├─────────────────────────────────────────────────────────────┤
│ 推荐层       hardware/score · recommendation/presets · analyze   │
├─────────────────────────────────────────────────────────────┤
│ 适配层       adapters/unreal (detect · settings-catalog · adapter)│
│              discovery (steam · epic · identity · processes)    │
├─────────────────────────────────────────────────────────────┤
│ 安全执行层   security (path-guard · hash · atomic-write)         │
│              executor/transaction (审批→备份→写入→校验→回滚)      │
│              store (plans / backups / logs)                     │
└─────────────────────────────────────────────────────────────┘
```

依赖方向单向向下：展示层只认工具/HTTP 的数据形状，适配层不写文件，写入只发生在
`executor`。

## 数据流

### 只读路径

```text
CIM (PowerShell) ──► probeHardware ──► HardwareProfile
                                     │
Steam/Epic 清单 ──► InstallCandidate ──► detectUnrealGame ──► GameInstallation
                                     │         (.uproject / IoStore / exe 版本)
                                     ▼
                         candidateConfigRoots（只返回已存在目录）
                                     ▼
                         UnrealAdapter.locateConfig/readConfig
                                     ▼
                         IniDocument（保留原始文本）
                                     ▼
                    scoreHardware + buildOperations ──► 推荐 / 预览
```

### 写入路径（`game_apply_patch`）

```text
工具管道 tools/pre-execute ──► ask（用户审批）
        │ 未批准 / 审批不可用 → 工具不会执行
        ▼
applyPlan(planId)
  1 计划存在且为 pending
  2 未过期（30 分钟）
  3 重新校验白名单（按当前游戏状态）
  4 游戏未运行（读进程列表，失败时按“运行中”处理）
  5 路径安全检查（根目录内、无符号链接/重解析点、非 UNC）
  6 当前文件 SHA-256 == 预览时哈希
  7 候选内容哈希 == 预览时计算值
  8 候选内容重新解析，且包含全部计划值、未丢失原键
  9 备份原始字节并校验备份哈希
 10 同目录临时文件 + fsync + 原子 rename（Windows 上重试占用）
 11 重新读取、校验哈希/结构/值
 12 失败则用备份恢复；成功则更新计划状态并写操作日志
```

## 关键模块

| 模块 | 位置 | 职责 |
| --- | --- | --- |
| INI 解析 | `packages/core/src/ini/` | 保留注释/顺序/缩进/分隔符/换行的无损模型；编码检测与往返校验；重复键与未知结构拒绝 |
| 路径安全 | `security/path-guard.ts` | 归一化、根目录包含、UNC 拒绝、符号链接/重解析点检测、realpath 越界检测 |
| 原子写入 | `security/atomic-write.ts` | 临时文件 + fsync + rename，Windows 占用重试，临时文件清理 |
| 执行器 | `executor/transaction.ts` | 审批网关、备份、写入、校验、回滚；恢复操作同样受审批与路径检查 |
| 注册表 | `store/store.ts` | `plans/`、`backups/`、`logs/operations.jsonl`、`cache/` |
| 知识库 | `knowledge/knowledge.ts` | 条目校验（含“已验证必须有证据”）、按 AppID/可执行文件/项目名匹配、版本门槛 |
| 适配器 | `adapters/unreal/` | 引擎识别、配置定位、读取、白名单校验；只产出候选文本，从不写盘 |
| 服务 | `service.ts` | 组合以上模块，暴露工具/HTTP/CLI 共用的方法 |

## 配置自动发现（v0.2）

```text
本地探测 probeLocalCandidates ──► 结构验证 verifyConfigCandidate ──► 候选打分
        │ 高置信（≥75）直接结束                    │ 不足且允许联网
        ▼                                          ▼
   路径知识 store/discovery                 ConfigResearchAgent（自带循环）
   + UI 确认 verifiedPath                  工具：搜索/抓取/目录/INI/评分/提交
        ▲                                          │ 假设（相对模板）
        └──────── 本地验证后才合并 ◄───────────────┘
```

- 发现范围：安装目录、项目目录（`%LOCALAPPDATA%\<Project>`、`My Games\<Project>`）、
  已确认配置根；不递归整个 `%LOCALAPPDATA%`，不扫全盘。
- 打分：结构 20、标准布局 15、项目名 15、UE 标记 10、新鲜度 10、来源 10（本地）；
  重复键扣 5。≥75 high、≥60 medium、其余 low。
- Agent：自带 provider（OpenAI 兼容，`GAME_TUNER_LLM_API_KEY`）+ 只读工具；
  DSH 内搜索复用 `ctx.web`，CLI 用 Tavily/Brave。网页内容是不可信数据，
  Agent 没有写工具；它的输出只是“假设”，必须被本地验证。
- 确认：`verifiedPath` 只能由用户确认写入；它与白名单验证、写入审批互相独立。

## 关键设计决策

1. **计划里存完整候选文本与哈希。**
   预览与应用之间不允许有任何漂移：应用时重新编码候选文本并比对哈希，不重新生成。

2. **写入工具只接受 `planId`。**
   模型不能直接提交路径或补丁对象，避免“任意路径 + 任意值”的写入原语。

3. **适配器不写文件。**
   所有持久化经过同一个执行器，审批、备份、哈希、回滚无法被某个适配器绕过。

4. **白名单必须“已验证 + 版本命中”。**
   `verified: true` 还需要 `verifiedAt` / `verifiedBy` / `evidence`，否则加载器会把它降级为
   未验证。

5. **未知一律拒绝，而不是猜测。**
   ANSI/GBK 编码、重复键、无法识别的行、非 UTF 编码、UNC 路径、重解析点、未知引擎版本
   都会导致写入被拒绝；读取仍尽量可用，并在结果里写明警告。

6. **UI 不提供写入入口。**
   Web App 只能预览并生成计划；真正的写入是一次 DSH 工具调用，因此必然经过审批管道。

## DSH 集成方式（0.2.2-rc.5）

- Host：`packages/dsh-bundle/index.js`
  - `inject = ['tools', 'webServer']`
  - `ctx.tools.register({ name, description, parameters, output, execute })`，参数是原始
    JSON Schema（对象根、`required` 数组），输出是字符串 + `render`；
  - `ctx.on('tools/pre-execute', ...)` 对 `game_apply_patch` / `game_restore_backup`
    返回 `{ kind: 'ask', reason, displayReason }`，由工具管道调用 `ctx.approval`；
  - `ctx.webServer.register({ kind: 'prefix', path: '/game-tuner/api', handler })`
    挂载只读 API。
- Client：`packages/dsh-bundle/client.js`
  - 单文件、无构建、无 import：通过 `window.__ModuleLoader__.load({ id, factory })` 注册；
  - `ctx.slots.inject('sidebar.footer.action', ...)` 放侧栏入口；
  - `ctx.slots.inject('shell.overlay', ...)` 放全屏面板（`shell.overlay` 默认点击穿透，
    面板自己声明 `pointer-events: auto`）；
  - 数据走同源 `fetch('/game-tuner/api/...')`。
- 为什么客户端不打包：本机环境下 Node 不解析 pnpm junction 路径，esbuild 的依赖解析
  不可靠；把客户端写成零依赖单文件可以彻底避开打包器和版本耦合，也便于审计。
