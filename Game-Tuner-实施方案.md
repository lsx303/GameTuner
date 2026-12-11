# Game Tuner：第一版工程实施方案

**项目代号：** `game-tuner`\
**产品定位：** 基于 DSH 的 Windows 游戏画质调节助手\
**首发范围：** Unreal Engine 4 / Unreal Engine 5\
**App 形态：** 集成在 DSH 中的 Web App\
**交付形式：** 完整 TypeScript 源码工程\
**方案版本：** 1.0\
**工程基线：** Game Tuner v0.1.0 scaffold

------------------------------------------------------------------------

## 1. 项目目标

Game Tuner 是一个面向 Windows PC
游戏的画质配置管理工具。它读取电脑硬件信息、识别已安装或正在运行的游戏、分析游戏配置，并根据硬件能力生成画质建议。

第一版优先打通 Unreal Engine 4/5
游戏的安全配置管理闭环。后续通过增加引擎适配器扩展到 Unity、Source /
Source 2 及其他具有可验证配置接口的游戏。

### 1.1 核心能力

-   读取 CPU、GPU、显存和系统内存等硬件信息。
-   扫描并识别游戏、可执行文件和引擎类型。
-   定位并读取已验证的游戏配置文件。
-   根据游戏、版本和硬件生成画质推荐。
-   提供性能优先、均衡、画质优先三种预设。
-   在修改前展示配置差异。
-   经用户明确审批后备份并修改配置。
-   校验写入结果，并支持恢复备份。
-   后续加入 FPS、Frame Time 和 CPU/GPU Busy 性能监控。

### 1.2 安全原则

Game Tuner 第一版以本地配置文件管理为主：

1.  默认只读，未经审批不写入。
2.  不修改游戏可执行文件或二进制文件。
3.  不注入游戏进程，不绕过反作弊。
4.  不在游戏运行时修改其配置。
5.  不根据游戏名称猜测配置路径。
6.  只修改经过验证的游戏和版本白名单参数。
7.  修改前备份并校验 SHA-256。
8.  审批不可用、路径不明确、文件格式无法安全解析时，必须拒绝写入。

------------------------------------------------------------------------

## 2. 产品范围与版本规划

### 2.1 第一版范围（P0）

-   Windows 10/11。
-   DSH Profile 与 Cordis Bundle 工程骨架。
-   DSH 内嵌 Web App 的前端原型。
-   硬件信息接入设计。
-   游戏发现与识别接口设计。
-   Unreal Engine 4/5 Adapter。
-   INI 配置解析与修改预览。
-   画质预设和推荐逻辑骨架。
-   审批、备份、哈希校验、写入和恢复的安全设计。
-   单元测试、安装文档和安全文档。

### 2.2 后续版本

  版本    目标
  ------- -------------------------------------------------------------
  v0.1    可运行的 TypeScript 工程骨架与独立 UI 原型
  v0.2    DSH 工具接入、真实硬件/游戏发现、UE4/UE5 读取和安全修改闭环
  v0.3    PresentMon 性能采集与优化前后对比
  v0.4    Unity Adapter
  v0.5+   Source / Source 2 和其他游戏专属适配器

### 2.3 引擎支持路线

  引擎                计划阶段   配置策略
  ------------------- ---------- -----------------------------------------
  Unreal Engine 4/5   第一版     INI 文件，按游戏和版本建立白名单
  Unity               第二阶段   PlayerPrefs、游戏配置文件及游戏专属适配
  Source / Source 2   第三阶段   CFG 与游戏专属参数
  其他/自研引擎       后续       通过 Adapter 插件逐款验证

不能因为游戏使用某个引擎，就假设所有该引擎游戏都具有相同配置路径或可安全修改相同参数。

------------------------------------------------------------------------

## 3. 总体技术架构

项目分为四层：

1.  **App 展示层**：Dashboard、游戏库、画质优化、AI
    分析、配置管理和性能监控。
2.  **AI 推荐层**：硬件分析、游戏分析、推荐策略和优化理由。
3.  **引擎适配层**：Unreal、Unity、Source 等独立 Adapter。
4.  **安全执行层**：路径校验、参数白名单、审批、备份、哈希校验、原子写入、验证和回滚。

### 3.1 技术选型

  模块       技术
  ---------- -----------------------------------------------------
  DSH 宿主   DeepSeek Harness
  插件系统   Cordis
  插件开发   TypeScript
  工具注册   `@deepseek-ai/dsh-tools`
  前端原型   React + Vite
  硬件检测   `@huanlin/dsh-plugin-device-info`（需验证版本兼容）
  配置解析   自定义 INI Parser
  本地存储   第一版 JSON/JSONL，后续 SQLite
  性能监控   PresentMon（第二阶段）
  测试       Vitest
  包管理     pnpm workspace

**DSH 集成注意事项：** Profile、Bundle、Cordis 插件和 Web App
是不同概念。React/Vite 原型并不会因为存在于仓库中就自动成为 DSH 内嵌
App。必须根据实际安装的 DSH 版本，确认其 Web App/UI
扩展机制、插件加载方式、工具定义和审批 Answerer 接口。

------------------------------------------------------------------------

## 4. App 页面规划

### 4.1 Dashboard

展示：

-   CPU 型号、核心数。
-   GPU 型号、显存。
-   系统内存总量和可用量。
-   游戏运行状态。
-   已识别游戏数量。
-   最近优化记录。

### 4.2 Game Library

功能：

-   扫描已安装游戏。
-   发现正在运行的游戏。
-   显示游戏名称、安装目录、可执行文件和引擎类型。
-   显示配置文件位置和支持状态。
-   标识未知或尚未适配的游戏。

识别时综合进程路径、安装信息、文件结构和游戏数据库，不只依赖游戏名称。

### 4.3 Graphics Optimizer

提供三种预设：

  模式       目标
  ---------- ----------------------------
  性能优先   降低部分画质负载，优先帧率
  均衡模式   平衡画质和性能
  画质优先   提高可验证的画质等级

高级参数按游戏白名单开放，例如纹理、阴影、视距、抗锯齿、后处理和特效质量。不能将通用
Unreal 参数无条件应用到所有游戏。

### 4.4 AI Analysis

分析：

-   CPU/GPU 可能的性能瓶颈。
-   显存和系统内存容量是否可能不足。
-   当前游戏设置与硬件能力的匹配程度。
-   推荐参数及推荐原因。
-   预测的不确定性。

没有基准测试证据时，不应承诺具体 FPS 提升。

### 4.5 Configuration Manager

展示：

-   原始配置。
-   修改后配置。
-   参数差异。
-   备份记录。
-   审批结果。
-   操作日志。
-   恢复历史版本的入口。

### 4.6 Performance Monitor（第二阶段）

展示：

-   平均 FPS。
-   1% Low。
-   Frame Time。
-   CPU Busy。
-   GPU Busy。
-   通过独立传感器后端获取的温度、功耗和利用率。

PresentMon 的 CPU Busy / GPU Busy 是帧级时间指标，不等同于 GPU
利用率、温度或功耗。

------------------------------------------------------------------------

## 5. 引擎 Adapter 设计

所有引擎适配器实现统一契约，前端、AI
推荐和安全执行器不需要知道每种引擎的内部差异。

建议接口：

``` ts
export interface GameEngineAdapter {
  id: string;
  detect(game: GameContext): Promise<boolean>;
  locateConfig(game: GameContext): Promise<ConfigFile[]>;
  readConfig(file: ConfigFile): Promise<GameSettings>;
  getSupportedSettings(game: GameContext): Promise<SettingDefinition[]>;
  validatePatch(patch: GamePatch): Promise<ValidationResult>;
}
```

建议由统一执行器负责审批、备份、写入和恢复。Adapter
负责识别配置格式、读取设置、校验参数和生成候选配置，不应各自绕过公共安全机制。

### 5.1 Unreal Adapter

首发负责：

-   UE4/UE5 游戏识别。
-   在已验证的配置根目录中查找
    `GameUserSettings.ini`、`Engine.ini`、`Scalability.ini`。
-   解析 INI section 和 key/value。
-   读取已支持参数。
-   对照游戏/版本白名单生成修改预览。
-   生成候选配置供统一执行器处理。

常见目录仅作为候选参考，必须通过进程路径、游戏安装信息或其他本地证据确认，不能仅凭游戏名称拼接路径。

------------------------------------------------------------------------

## 6. DSH Tools 规划

第一版建议提供以下工具接口：

  工具                            作用
  ------------------------------- ----------------------------
  `game_list_running`             获取正在运行的游戏
  `game_scan_installed`           扫描已安装游戏
  `game_identify`                 识别游戏、引擎和版本
  `game_read_profile`             读取游戏配置
  `game_get_supported_settings`   查询白名单参数
  `game_analyze`                  分析硬件和游戏
  `game_recommend`                生成画质推荐
  `game_preview_patch`            预览修改差异
  `game_backup_profile`           备份配置
  `game_apply_patch`              审批后应用已保存的修改计划
  `game_restore_backup`           恢复备份

硬件信息优先调用设备插件已有的只读工具，例如
`win_cpu`、`win_gpu`、`win_memory`。不要假设自定义 DSH Tool
能直接调用另一个模型工具；应通过 Agent
编排、明确的服务接口或设备插件提供的数据完成归一化。

### 6.1 修改计划约束

`game_apply_patch`
不接受模型任意提交的文件路径或补丁对象。它只接受已保存的
`planId`，执行时重新检查：

-   游戏身份。
-   配置文件路径。
-   原始文件哈希。
-   参数白名单。
-   计划过期时间。
-   游戏运行状态。
-   审批结果。

------------------------------------------------------------------------

## 7. 安全修改流程

固定流程：

1.  识别游戏和引擎。
2.  确认配置文件路径。
3.  读取原始配置并计算哈希。
4.  AI 根据白名单生成候选修改。
5.  展示修改前后差异。
6.  请求 DSH 用户审批。
7.  检查游戏是否运行。
8.  再次验证原始文件哈希。
9.  创建备份并验证备份哈希。
10. 写入临时文件。
11. 验证候选配置格式和内容。
12. 使用适合 Windows 的安全替换方式提交。
13. 重新读取并验证最终配置。
14. 记录操作结果和恢复位置。

### 7.1 必须拒绝的情况

-   审批服务不可用或用户未批准。
-   游戏正在运行。
-   文件哈希与预览时不同。
-   路径不在允许的配置根目录内。
-   文件编码或语法无法安全解析。
-   参数不在游戏/版本白名单中。
-   检测到重复键或不支持的复杂语法。
-   发现符号链接、Windows reparse point 或其他路径逃逸风险。
-   无法验证备份。

### 7.2 生产写入前的安全补全

-   Windows reparse point / symlink 防护。
-   路径规范化和 UNC 路径边界处理。
-   ACL 与文件所有权检查。
-   文件锁和跨进程并发控制。
-   Windows 原子替换与崩溃恢复。
-   临时文件清理。
-   编码检测与 round-trip 测试。
-   完整 INI 语法支持或严格拒绝未知结构。
-   版本化、可审计的游戏参数目录。
-   审批 Answerer 的真实交互测试。
-   备份保留策略和恢复验证。

------------------------------------------------------------------------

## 8. Monorepo 工程结构

``` text
game-tuner/
├── apps/
│   └── ui/
│       ├── src/
│       │   ├── pages/
│       │   ├── components/
│       │   ├── services/
│       │   └── styles/
│       ├── index.html
│       └── package.json
├── packages/
│   ├── core/
│   │   ├── src/
│   │   │   ├── adapters/unreal/
│   │   │   ├── discovery/
│   │   │   ├── executor/
│   │   │   ├── recommendation/
│   │   │   ├── security/
│   │   │   └── types.ts
│   │   └── tests/
│   └── dsh-bundle/
│       ├── src/index.ts
│       ├── cordis.patch.yml
│       └── package.json
├── profile/
│   ├── package.json
│   ├── cordis.patch.yml
│   └── prompts/game-tuner.md
├── knowledge/
│   ├── engines/
│   ├── games/
│   └── hardware/
├── docs/
│   ├── ARCHITECTURE.md
│   ├── INSTALLATION.md
│   ├── SECURITY.md
│   └── ROADMAP.md
├── package.json
├── pnpm-workspace.yaml
└── README.md
```

------------------------------------------------------------------------

## 9. 开发计划

以下为初步估算，假设有熟悉 TypeScript、Windows 和 DSH
的开发者。实际时间取决于 DSH API 对接和目标游戏的适配复杂度。

### 第一阶段：基础工程

-   创建 pnpm Monorepo。
-   创建 DSH Profile 和 Bundle。
-   固定 DSH 版本并验证 Cordis 插件加载。
-   确定 DSH Web App/UI 集成方式。
-   建立共享数据结构和测试框架。

### 第二阶段：硬件与游戏识别

-   接入设备信息插件。
-   实现进程扫描。
-   实现游戏安装信息扫描。
-   建立游戏身份与引擎识别流程。
-   建立配置根目录验证机制。

### 第三阶段：Unreal 配置适配

-   实现保留原始文本的 INI Parser。
-   支持读取已验证配置。
-   建立按游戏和版本区分的设置白名单。
-   实现修改预览和候选配置生成。
-   对未知编码、重复键和不支持语法采取拒绝策略。

### 第四阶段：安全执行

-   接入 DSH Approval。
-   实现备份和哈希验证。
-   实现路径保护和文件锁。
-   实现安全写入、验证和回滚。
-   完成安全测试。

### 第五阶段：AI 与 App

-   完成三种预设。
-   完成硬件与游戏分析。
-   完成 Dashboard、游戏库、画质优化和配置管理。
-   将 UI 连接到 DSH Tool/API。

### 第六阶段：测试与交付

-   在实际 UE4/UE5 游戏上验证。
-   验证审批拒绝、审批不可用和文件冲突场景。
-   验证备份和恢复。
-   制作安装、升级和使用文档。

------------------------------------------------------------------------

## 10. 验收标准

### 基础环境

-   DSH Profile 能独立启动。
-   Bundle 能按目标 DSH 版本加载。
-   工具正确注册。
-   Web App 能在 DSH 中打开。
-   设备信息能读取。

### 游戏识别

-   至少验证一款 UE4 游戏。
-   至少验证一款 UE5 游戏。
-   能确认游戏身份和配置根目录。
-   不支持的游戏明确显示为未适配。

### 配置安全

-   能读取和解析支持范围内的 INI。
-   能展示修改预览。
-   未审批时不能写入。
-   审批不可用时不能写入。
-   修改前能创建并验证备份。
-   写入后能验证结果。
-   能恢复原始配置。
-   文件发生并发变化时拒绝应用旧计划。

### App 与 AI

-   能显示硬件和游戏信息。
-   能生成三种画质预设。
-   能解释推荐依据。
-   能展示配置差异。
-   能查看操作历史。

------------------------------------------------------------------------

## 11. 当前工程骨架状态与限制

当前 `game-tuner-v0.1.0-source.zip`
是可运行的工程骨架，不应误认为已经完成 DSH
集成或具备生产级游戏配置写入能力。

### 已创建

-   pnpm workspace 和 TypeScript 基础配置。
-   `@game-tuner/core` 核心包。
-   Unreal INI Parser 初版及单元测试。
-   Unreal Adapter 的示例白名单。
-   基础画质预设生成逻辑。
-   SHA-256 辅助函数。
-   保守的事务执行骨架。
-   React/Vite UI 原型。
-   DSH Bundle 占位入口。
-   DSH Profile 配置骨架。
-   安装、架构、安全和路线图文档。

### 尚未完成或未经实际验证

-   DSH Bundle 的 `apply()` 当前是 no-op。
-   尚未针对具体 DSH 版本实现并编译真实的 Tool 注册。
-   React/Vite UI 目前是独立原型，尚未嵌入 DSH。
-   尚未完成真实游戏扫描和游戏身份识别。
-   尚未完成真实硬件数据到 UI 的数据通路。
-   尚未完成实际 UE4/UE5 游戏配置路径定位。
-   当前 Unreal 白名单是示例，不是经逐款游戏验证的参数数据库。
-   当前事务执行器故意不提交配置修改，不能用于真实游戏文件写入。
-   Windows 路径、ACL、reparse point、锁和原子替换等生产级防护仍需实现。
-   DSH Approval 的交互 Answerer 尚未接入验证。
-   尚未进行真实游戏的端到端测试。

**在以上项目完成前，工程应保持只读/原型状态，不要对真实游戏配置启用写入。**

------------------------------------------------------------------------

## 12. 本地开发命令

在仓库根目录执行：

``` powershell
corepack enable
pnpm install

# 运行核心单元测试
pnpm --filter @game-tuner/core test

# 构建核心包
pnpm --filter @game-tuner/core build

# 构建 UI
pnpm --filter @game-tuner/ui build

# 本地启动 UI 原型
pnpm dev:ui
```

本地 UI 默认地址：

``` text
http://127.0.0.1:4173
```

### DSH 接入步骤（待目标版本验证）

1.  确认本机 DSH 版本和插件 API。
2.  使用 DSH CLI 创建 Web Profile。
3.  按目标 DSH 版本实现并构建 Bundle。
4.  使用 DSH CLI 安装本地 Bundle。
5.  检查 `dsh --profile game-tuner --dump-config`。
6.  启动 Profile。
7.  验证工具注册、审批流程和 Web App 接入。

不要把示例命令执行成功与完整集成成功混为一谈；必须通过目标 DSH
版本的真实启动和集成测试。

------------------------------------------------------------------------

## 13. 参考资料

-   DSH
    官方仓库与文档：<https://github.com/deepseek-ai/deepseek-harness>
-   DSH
    工具开发教程：<https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cookbook/adding-a-tool.md>
-   DSH Profile / Bundle
    发布说明：<https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md>
-   DSH Approval
    子系统：<https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/approval.md>
-   设备信息插件：<https://github.com/lsz-asd/dsh-plugin-device-info>
-   PresentMon：<https://github.com/GameTechDev/PresentMon>

> 参考文档和 API 可能随 DSH 版本变化。实际开发时应以锁定的 DSH
> 版本及其对应文档、类型定义和集成测试结果为准。

------------------------------------------------------------------------

## 14. 下一步执行顺序

建议按以下顺序继续开发：

1.  确认目标 DSH 版本，并完成一个最小 Cordis 插件加载验证。
2.  确认 DSH Web App 的正式扩展入口，将当前 React 原型接入。
3.  完成 DSH Tool 注册和设备信息读取。
4.  实现只读游戏扫描与 UE4/UE5 配置定位。
5.  建立第一款实际测试游戏的参数白名单。
6.  完成 INI 修改预览和测试。
7.  接入审批、备份、写入、验证与恢复。
8.  通过端到端安全验收后，才开放真实配置写入。

**交付原则：先实现可验证的只读功能，再开放受审批保护的写入功能；先验证具体游戏，再逐步扩大支持范围。**
