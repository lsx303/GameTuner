# 安装与使用

## 前置条件

**安装包用户**（桌面 App）：

- Windows 10/11 x64
- 不需要 Node、pnpm 或 DSH；安装包自带 Node 运行时
- 模型 Key（AI 助手需要联网）：`GAME_TUNER_LLM_API_KEY` 或 `DEEPSEEK_API_KEY`

**开发 / DSH 插件**：

- Node.js ≥ 22（本机验证使用 Node 24.21.0）
- pnpm（`corepack enable` 或 `pnpm` 11）
- DSH 0.2.2-rc.5（仅插件模式需要）

## 桌面 App 安装包

```powershell
# 构建（开发者，需要 Inno Setup 6/7）
pnpm build:core
pnpm app:build
pnpm installer:build
```

产物：`dist/installer/GameTuner-Setup.exe`（约 23.9 MB，自带 Node）。

1. 双击安装（按用户安装，不需要管理员）；
2. 桌面/开始菜单出现「画质助手」；
3. 首次使用 AI：打开「AI 助手 → 模型设置」，填 API Key，点「测试连接」→「保存并应用」，
   立即生效，不需要重启。
   也可以使用环境变量：`setx GAME_TUNER_LLM_API_KEY "sk-..."`（作为后备）。

安装包**不依赖 DSH**；AI 仍需联网调用 OpenAI 兼容接口（默认 DeepSeek）。

## 本地开发

```powershell
cd D:\画质调节助手
corepack enable
pnpm install

pnpm test          # 127 个单元测试
pnpm build         # 构建 core 与 UI 原型
pnpm dev:ui        # 独立 UI 原型：http://127.0.0.1:4173
```

独立原型使用 `apps/ui/src/mock-api.js` 的演示数据，不接触真实硬件或游戏文件。

### 本仓库的 pnpm 配置说明

`.npmrc` 里设置了：

- `store-dir=.pnpm-store`（把包缓存放在仓库内，避免沙箱/权限问题）
- `package-import-method=copy`
- `shamefully-hoist=true`

这是为了绕开两个本机限制：Node 不解析 pnpm 的 junction 真实路径、以及禁止子进程的
沙箱环境。不是项目本身的运行要求。

## 安装到 DSH

1. 先构建核心包（插件依赖 `packages/core/dist`）：

   ```powershell
   pnpm build:core
   ```

2. 打开 **Plugins → Add plugin**，选择目录：

   ```text
   D:\画质调节助手\packages\dsh-bundle
   ```

   Plugin Manager 会把它以 `link:` 方式加入当前 Profile（本机为 `desktop`），
   并在 `cordis.patch.yml` 里插入 `game-tuner` 行。

3. 安装结果确认：

   - 插件列表出现 **画质调节助手**（`@game-tuner/dsh-bundle`），状态 active；
   - 新会话的工具列表出现 11 个 `game_*` 工具；
   - 左侧栏底部出现「◎ 画质调节」。

4. 如果刚更新过插件代码，DSH 对已加载模块有缓存：**重启 DSH**（或移除后重新安装）
   才会加载新的 JS 模块。

## 使用

### 在对话中

```text
帮我扫描本机的 UE 游戏，并对《霍格沃茨之遗》做一次均衡模式的分析。
```

助手会依次调用 `game_scan_installed` → `game_identify` → `game_read_profile` →
`game_analyze` / `game_recommend`。

要修改配置：

1. `game_preview_patch(gameId, preset)` 生成计划，返回 `planId` 与前后差异；
2. 用户确认后 `game_apply_patch(planId)`，DSH 弹出审批；
3. 审批通过才写入；写入前会备份，写入后会校验；
4. 需要回退时 `game_restore_backup(backupId)`。

### 在面板中

- **仪表盘**：硬件、评分、已识别游戏、最近操作、备份数量。
- **游戏库**：选择当前游戏，查看安装目录、配置目录、识别证据与警告。
- **画质优化**：选择预设 → 生成预览 → 查看差异与计划 ID → 复制「应用指令」回到对话。
- **AI 分析**：瓶颈判断、设置匹配度、不确定性。
- **配置管理**：当前配置值、备份记录、操作日志。
- **性能监控**：第二阶段能力说明（当前不采集帧率）。

## 配置自动发现

Game Tuner 可以自己找配置文件：本地探测 → 结构验证打分 → 置信度不足时由内置 Agent
联网研究 → 本地复核。

- 面板：游戏库 → 每款游戏卡片上的「自动查找配置」；结果为候选列表（分数/证据），
  点「确认该路径」后成为该游戏的生效配置。
- 工具：`game_discover_config(gameId, { allowWeb })`、`game_confirm_config_path`、
  `game_get_agent_run`。
- CLI：`game-tuner discover <gameId> [--no-web]`、`game-tuner confirm <gameId> <path>`。

联网研究需要模型 Key（自备，DeepSeek/OpenAI 兼容端点）：

```powershell
$env:GAME_TUNER_LLM_API_KEY = "sk-..."      # 或 DEEPSEEK_API_KEY
# 可选
$env:GAME_TUNER_LLM_BASE_URL = "https://api.deepseek.com/v1"
$env:GAME_TUNER_LLM_MODEL = "deepseek-chat"
```

DSH 内搜索优先用 DSH 已配置的 `ctx.web`；**该 provider 不可用时自动回退到无 Key 的
公共搜索**（PCGamingWiki MediaWiki API + DuckDuckGo HTML），因此没有搜索 Key 也能研究。
CLI 可以用 `GAME_TUNER_SEARCH_PROVIDER=tavily|brave` 配自己的搜索后端；不配时同样走
公共兜底，`=none` 可完全关闭联网。

> Agent 只读：没有写文件、执行命令或修改系统的工具；网页内容按不可信数据处理。

## 验证安装

```powershell
# 插件状态
dsh --profile desktop --dump-config | Select-String game-tuner

# HTTP API（只读）
Invoke-RestMethod http://127.0.0.1:53632/game-tuner/api/health

# 命令行（不依赖 DSH）
node packages/core/dist/cli.js hardware
node packages/core/dist/cli.js scan --refresh
```

在 DSH 会话里让助手调用 `game_list_running`，应返回运行中的游戏列表（可为空）。

## 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| 插件 active 但工具不可用 | 工具在**新会话**生效；刷新页面或新建会话 |
| 左侧栏没有「画质调节」 | 客户端模块未加载：重启 DSH；确认 Plugins 中插件为启用 |
| 面板空白 / 请求失败 | `/game-tuner/api` 未挂载：确认 DSH 的 web 服务可用；查看 DSH 日志 |
| `game_apply_patch` 总是被拒绝 | 当前没有已验证白名单（预期行为）。见 `knowledge/README.md` |
| 扫描不到游戏 | 目前只扫描 Steam / Epic 清单；非启动器安装的游戏需要 `knowledge` 中加入匹配规则 |
| 引擎版本显示 unknown | 打包游戏没有 `.uproject` 且可执行文件没有版本资源；需要知识库提供版本 |
| 修改后 DSH 仍执行旧逻辑 | 已安装模块有缓存，重启 DSH |
