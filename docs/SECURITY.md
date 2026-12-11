# 安全模型

Game Tuner 的目标是：**在没有明确、可审计的用户同意之前，绝不修改游戏文件。**

## 原则

1. 默认只读，写入必须审批。
2. 不修改游戏可执行文件或二进制文件。
3. 不注入进程，不绕过反作弊。
4. 游戏运行时拒绝写入。
5. 不根据游戏名称猜测配置路径。
6. 只修改已验证白名单中的参数，或游戏自身写入过、被学习且未被拒绝的参数。
7. 修改前备份并校验 SHA-256，写入后重新校验。
8. 审批不可用、路径不明确、文件格式无法安全解析时，拒绝写入。

## 审批如何发生

DSH 0.2.2 的审批不是工具定义上的字段，而是**工具执行前的管道决策**：

```js
ctx.on('tools/pre-execute', (exec, next) => {
  if (!WRITE_TOOLS.has(exec.name)) return next();
  return { kind: 'ask', reason, displayReason: { en, zh } };
});
```

工具管道会把 `ask` 交给 `ctx.approval.request(...)`，并处理四种结果：
`allowed-once` / `rejected` / `cancelled` / `unavailable`。后三种都不会执行工具主体。
因此：

- 用户拒绝 → 工具不执行；
- 审批服务缺失 → 工具不执行（fail closed）；
- 权限策略为 `never`（完全权限模式）→ 管道直接放行，这是用户显式选择的策略，
  此时写入不再逐次弹窗。

执行器内部还会再要一次审批结果（`ApprovalGateway`），这是纵深防御：
即使有人绕过工具管道直接调用服务，默认网关也返回 `unavailable`，写入被拒绝。
DSH 插件在工具已获审批后向执行器声明 `approved`。

桌面 App 不使用 DSH 审批：内置 agent 在调用写入工具前发 `approval` 事件，UI 显示审批卡片，
只有用户点“允许一次”才继续；5 分钟无响应按拒绝处理。面板的试运行则使用窗口内
`confirm` + 服务端 `confirm:true` 双条件。

## 写入前重新检查

`game_apply_patch` 只接受 `planId`。应用时重新检查：

| 检查 | 失败结果 |
| --- | --- |
| 计划存在且 `pending` | `PLAN_NOT_FOUND` / `PLAN_NOT_PENDING` |
| 计划未过期（30 分钟） | `PLAN_EXPIRED` |
| 白名单已验证，**或**计划中的每个键都已由游戏自身写入并被学习、且未被标记 rejected | `PATH_REJECTED`（附原因） |
| 游戏未运行 | `GAME_RUNNING` |
| 路径在配置根目录内、非 UNC、无符号链接/重解析点 | `PATH_REJECTED` |
| 当前文件哈希 == 预览时哈希 | `HASH_MISMATCH` |
| 候选内容哈希 == 预览时计算值 | `CANDIDATE_INVALID` |
| 候选内容可解析、含全部计划值、未丢键 | `CANDIDATE_INVALID` |
| 备份写入并校验成功 | `BACKUP_FAILED` |
| 写入 + 重新校验成功 | `VERIFY_FAILED` → 自动恢复 |
| 自动恢复成功 | 返回 `VERIFY_FAILED` 并说明已恢复 |
| 自动恢复失败 | `ROLLBACK_FAILED`，提示用备份路径手动恢复 |

任何拒绝都会写进 `operations.jsonl`（`action: "refuse"`），可以在「配置管理」里看到。

## 被拒绝的情况

- 审批服务不可用或用户未批准；
- 游戏正在运行（读取进程失败时按“运行中”处理，fail closed）；
- 文件哈希与预览时不同；
- 路径不在允许的配置根目录内；
- 文件编码不是 UTF-8 / UTF-8 BOM / UTF-16LE / UTF-16BE；
- 文件存在重复键或无法识别的行；
- 参数不在该游戏/版本白名单中；
- 检测到符号链接、Windows reparse point、UNC 路径或 realpath 越界；
- 无法创建或验证备份。

## 编码与格式

- 只接受带 BOM 的 UTF-16LE/BE、UTF-8（含/不含 BOM）。
- BOM-less 内容必须是合法 UTF-8；否则按 ANSI/GBK 拒绝，避免静默改码。
- 解析保留原始行文本，未修改的行逐字节输出；修改的行保留缩进、键与分隔符两侧空白、
  行尾与文件编码。
- 重复 section 允许；同一 section 内重复 key 拒绝写入。
- Unreal 数组操作（`+Key`、`-Key`、`.Key`、`!Key`）只读展示，不参与修改。

## 路径安全

- 配置根目录来自“确实存在的目录”：安装目录、`%LOCALAPPDATA%\<Project>`、
  `Documents\My Games\<Project>` 等候选，且必须已存在。
- 文件必须位于配置根目录内（大小写不敏感、分隔符归一化）。
- 拒绝 UNC 路径。
- 逐级 `lstat` 检查符号链接；`realpath` 必须与请求路径一致且仍在根目录内，
  以覆盖 junction / reparse point 逃逸。

## 数据与隐私

- 所有数据保存在本机 `%LOCALAPPDATA%\GameTuner`：计划、备份、操作日志、硬件/游戏缓存。
- 不发网络请求；`@game-tuner/core` 无运行时依赖。
- 备份是原始字节副本，权限为创建者读写。
- 计划包含完整候选文本与哈希，30 分钟后失效。

## 配置发现 Agent 的边界

- **只读工具**：`web_search`、`web_fetch`、`list_dir`、`read_head`、`probe_ini`、`glob`、
  `lookup_knowledge`、`score_candidate`；没有写文件、执行命令或修改系统的工具。
- **读取范围**：安装目录、`%LOCALAPPDATA%\<项目>`、`Documents\My Games\<项目>`、
  已确认配置根。不再递归整个 `%LOCALAPPDATA%`（早期实现曾这样做，已收紧）。
- **网络**：只允许公开 http/https；拒绝 localhost、内网地址、`file:` 与 `.local`；
  响应截断；搜索查询只含游戏名/引擎/版本，不含用户名与本机绝对路径。
  搜索优先使用配置的 provider，失败时回退到 `pcgamingwiki.com` 的 MediaWiki API 与
  `html.duckduckgo.com`（同样是公开 http/https，同样受上述守卫约束）。
- **提示注入**：网页正文标记为不可信数据，系统提示明确禁止执行其中指令；即使模型被
  诱导，它也没有写工具，且网页给出的路径必须通过本地结构验证才会进入候选。
- **模型数据**：使用自带 API Key 时，游戏名、安装目录、候选路径会发给模型端点；
  这是使用联网研究的必要代价，Key 与端点由用户配置，不写入日志。
- **预算**：12 步 / 3 次搜索 / 6 次抓取 / 60 秒 / 单次输出 1200 token；超限中止。
- **审计**：`AgentRun` 记录每一步工具、参数摘要、结果哈希、查询、URL、token 用量，
  保存在 `%LOCALAPPDATA%\GameTuner\discovery\runs\`。

## HTTP 接口

`/game-tuner/api/*` 全部是**只读或元数据**接口：

- 读取：health、snapshot、games、profile、analysis、preview、logs、backups、plans、
  knowledge、config-paths、agent-runs、discover-jobs；
- 触发发现：`POST /games/:id/discover`（会调用模型/搜索，产生费用）；
- 确认路径：`POST /games/:id/config-paths/confirm`（只写 Game Tuner 自己的元数据，
  不碰游戏文件）。

**插件模式的 `/game-tuner/api` 没有应用补丁或恢复备份的入口**；这两件事只能通过工具调用，
因此必须经过 DSH 审批。桌面 App 额外提供 `/api/trial/apply|rollback` 供面板试运行使用，
但要求 `confirm: true`，且写入仍走执行器的授权、备份、哈希与回滚检查。

## 已知限制

1. **HTTP API 无鉴权。** DSH 的 web 服务与 App 服务都只绑定回环地址，但自定义路由不做身份校验。
   因此同一台机器上的其他进程可以读取 `/game-tuner/api/*` 与 App 的 `/api/*`，也可以触发
   一次配置发现（可能产生模型/搜索费用）。App 的试运行写接口需要 `confirm:true`，但本机
   进程仍可直接调用；写入本身仍受授权/哈希/备份/游戏未运行检查保护。
2. **不校验 ACL / 文件所有者。** 当前只检查路径与重解析点；如果配置文件被其他用户或
   进程以异常 ACL 控制，本工具不会发现。
3. **无跨进程文件锁。** 并发保护依赖“预览时哈希 + 写入前重新比对”；两个 Game Tuner
   实例同时应用不同计划时，后一个会因哈希不匹配失败。
4. **无崩溃恢复日志。** 写入是原子 rename；若进程在 rename 前崩溃，只会留下临时文件
   （下次运行可清理）。
5. **DSH 权限策略为“完全权限”时不会逐次弹窗。** 这是 DSH 的会话策略，不是本插件能绕过
   的；需要审批体验时请使用 `ask` 模式。
6. **已验证白名单为空。** 插件模式对真实游戏的预设写入仍会拒绝；桌面 App 可通过
   “学习 + 试运行”获得写入授权（霍格沃茨已实测），但只覆盖游戏自己写过的键。
