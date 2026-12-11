/**
 * Game Tuner — DSH Host plugin.
 *
 * Registers the `game_*` tools, the approval gate for write tools, and the
 * read-only HTTP API the Web UI uses. It is plain ESM with no dependencies
 * beyond `@game-tuner/core` in this repository, so it needs no bundler and no
 * install step: DSH links a local bundle directory.
 *
 * Safety model:
 *  - tools that write (apply / restore) are gated by the tool pipeline's
 *    `tools/pre-execute` approval waterfall;
 *  - the HTTP API exposes no write endpoint at all;
 *  - the executor re-checks the plan, hashes, path and game state.
 */
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  GameTunerService,
  PRESETS,
  hardwareSummary,
  scoreHardware,
} from '@game-tuner/core';
import { createApiHandler } from './api.js';
import { createDshWebPort } from './web-port.js';

export const name = 'game-tuner';

/**
 * `tools` registers the model-facing tools; `webServer` mounts the read-only
 * HTTP API the Web UI uses; `web` supplies the search/fetch backend the
 * discovery agent uses (the user's configured DSH providers).
 */
export const inject = ['tools', 'webServer', 'web'];

const here = path.dirname(fileURLToPath(import.meta.url));

const WRITE_TOOLS = new Set(['game_apply_patch', 'game_restore_backup']);

const PRESET_SCHEMA = {
  type: 'string',
  enum: PRESETS.map((preset) => preset.id),
  description: '画质预设：performance（性能优先）、balanced（均衡）、quality（画质优先）。',
};

const JSON_SCHEMA = { type: 'string' };

function describeJson(value) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/**
 * Resolve the knowledge directory.
 *
 * Order: explicit plugin config, a packaged copy beside this file, then the
 * repository's canonical knowledge directory (the linked-checkout case).
 */
export function resolveKnowledgeDir(config) {
  if (typeof config?.knowledgeDir === 'string' && config.knowledgeDir.trim() !== '') {
    return config.knowledgeDir;
  }
  const packaged = path.join(here, 'knowledge');
  if (existsSync(packaged)) return packaged;
  return path.resolve(here, '..', '..', 'knowledge', 'games');
}

/** Build the tool definitions once, against one service instance. */
export function createToolDefinitions(service) {
  const tool = (definition) => ({
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    ...(definition.timeoutMs ? { timeoutMs: definition.timeoutMs } : {}),
    output: {
      schema: JSON_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: describeJson(value) }],
    },
    async execute(args) {
      const result = await definition.run(args ?? {});
      return describeJson(result);
    },
  });

  return [
    tool({
      name: 'game_list_running',
      description:
        '列出这台机器上正在运行、且能被已识别游戏安装目录匹配到的游戏进程。只读，不修改任何文件。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => {
        const result = await service.listRunning();
        return {
          running: result.games,
          unmatchedProcesses: result.running.filter((entry) => entry.gameId === null).slice(0, 20),
        };
      },
    }),
    tool({
      name: 'game_scan_installed',
      description:
        '扫描 Steam / Epic 安装清单，识别已安装的 Unreal Engine 4/5 游戏、可执行文件、项目名和已存在的配置目录。只读。',
      parameters: {
        type: 'object',
        properties: {
          refresh: { type: 'boolean', description: '为 true 时忽略缓存，重新扫描磁盘。' },
        },
        additionalProperties: false,
      },
      run: async (args) => {
        const result = await service.scanInstalledGames({ refresh: args.refresh === true });
        return result;
      },
    }),
    tool({
      name: 'game_add_manual_game',
      description:
        '手动添加没有 Steam/Epic 清单的游戏（GOG、Xbox/Game Pass、EA、Ubisoft、绿色版等）。只需安装目录；可执行文件与配置目录可选，留空由本地证据自动识别。只写 Game Tuner 自己的游戏列表，不修改游戏文件。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '显示名称（可选）。' },
          installDir: { type: 'string', description: '游戏安装目录（必填）。' },
          executable: { type: 'string', description: '主程序 exe（可选，必须位于安装目录内）。' },
          configDir: { type: 'string', description: '配置目录（可选，例如 Saved\\Config\\WindowsNoEditor）。' },
        },
        required: ['installDir'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.installDir, 'installDir');
        const game = await service.addManualGame({
          name: args.name,
          installDir: args.installDir,
          executable: args.executable,
          configDir: args.configDir,
        });
        return {
          ok: true,
          game: {
            id: game.id,
            name: game.name,
            installDir: game.installDir,
            executable: game.executable,
            configRoots: game.configRoots,
            engine: game.engine,
            warnings: game.warnings,
          },
        };
      },
    }),
    tool({
      name: 'game_identify',
      description:
        '读取一款已识别游戏的身份：引擎与版本、安装目录、可执行文件、项目名、配置目录、识别证据和警告。只读。',
      parameters: {
        type: 'object',
        properties: {
          gameId: {
            type: 'string',
            description: '游戏 id（来自 game_scan_installed）。省略时返回全部已识别游戏的摘要。',
          },
        },
        additionalProperties: false,
      },
      run: async (args) => {
        if (typeof args.gameId === 'string' && args.gameId !== '') {
          const game = await service.getGame(args.gameId);
          return { game };
        }
        const games = await service.listGames();
        return { count: games.length, games };
      },
    }),
    tool({
      name: 'game_read_profile',
      description:
        '读取一款游戏配置文件里已解析的设置值，附带文件路径、编码、可写白名单状态和警告。只读，不修改文件。',
      parameters: {
        type: 'object',
        properties: { gameId: { type: 'string', description: '游戏 id。' } },
        required: ['gameId'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        const profile = await service.readProfile(args.gameId);
        return {
          game: profile.game,
          file: profile.configFile,
          encoding: profile.settings?.encoding ?? null,
          values: profile.values,
          whitelistStatus: profile.whitelistStatus,
          warnings: profile.warnings,
        };
      },
    }),
    tool({
      name: 'game_get_supported_settings',
      description:
        '查询一款游戏允许修改的参数白名单，以及该游戏是否已通过真机验证、引擎版本是否在验证范围内。只读。',
      parameters: {
        type: 'object',
        properties: { gameId: { type: 'string', description: '游戏 id。' } },
        required: ['gameId'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        const result = await service.getSupportedSettings(args.gameId);
        return result;
      },
    }),
    tool({
      name: 'game_analyze',
      description:
        '根据硬件评分与当前游戏配置分析可能的瓶颈和设置匹配度。不会预测具体 FPS，并会明确列出不确定性。只读。',
      parameters: {
        type: 'object',
        properties: { gameId: { type: 'string', description: '游戏 id。' } },
        required: ['gameId'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        return service.analyze(args.gameId);
      },
    }),
    tool({
      name: 'game_recommend',
      description:
        '生成某个预设下的画质推荐，包含每一项修改的前后值、调整理由和警告。只读，不写入。',
      parameters: {
        type: 'object',
        properties: {
          gameId: { type: 'string', description: '游戏 id。' },
          preset: PRESET_SCHEMA,
        },
        required: ['gameId', 'preset'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        return service.recommend(args.gameId, args.preset);
      },
    }),
    tool({
      name: 'game_preview_patch',
      description:
        '生成修改预览：展示前后差异、计算原始与候选文件哈希，并保存一个 30 分钟内有效的修改计划（planId）。如果游戏没有已验证白名单，会自动改用“游戏自身写入过的键”（学习模式）生成计划。不会写入游戏文件。',
      parameters: {
        type: 'object',
        properties: {
          gameId: { type: 'string', description: '游戏 id。' },
          preset: PRESET_SCHEMA,
        },
        required: ['gameId', 'preset'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        const preview = await service.previewPatch(args.gameId, args.preset);
        return {
          writeAllowed: preview.writeAllowed,
          refusal: preview.refusal,
          game: { id: preview.game.id, name: preview.game.name },
          file: preview.configFile,
          operations: preview.operations,
          skipped: preview.skipped.slice(0, 20),
          warnings: preview.warnings,
          plan: preview.plan
            ? {
                id: preview.plan.id,
                createdAt: preview.plan.createdAt,
                expiresAt: preview.plan.expiresAt,
                originalHash: preview.plan.originalHash,
                expectedHash: preview.plan.expectedHash,
                operationCount: preview.plan.operations.length,
              }
            : null,
        };
      },
    }),
    tool({
      name: 'game_backup_profile',
      description:
        '把一款游戏当前的配置文件复制到 Game Tuner 的备份目录并记录 SHA-256，不修改游戏文件，无需审批。',
      parameters: {
        type: 'object',
        properties: { gameId: { type: 'string', description: '游戏 id。' } },
        required: ['gameId'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        return service.backupProfile(args.gameId);
      },
    }),
    tool({
      name: 'game_apply_patch',
      description:
        '应用一个已保存的修改计划。只接受 planId，会重新校验游戏身份、文件哈希、计划有效期与游戏运行状态；计划里的键必须来自已验证白名单，或由游戏自身写入并被学习过。需要用户审批，审批不可用时拒绝写入。',
      parameters: {
        type: 'object',
        properties: {
          planId: { type: 'string', description: 'game_preview_patch 返回的计划 id。' },
        },
        required: ['planId'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.planId, 'planId');
        return service.applyPatch(args.planId);
      },
    }),
    tool({
      name: 'game_restore_backup',
      description:
        '用一份备份覆盖回原配置文件。会先校验备份哈希，并把当前状态另存为新的备份；需要用户审批。',
      parameters: {
        type: 'object',
        properties: {
          backupId: { type: 'string', description: '备份 id（来自 game_backup_profile 或应用记录）。' },
        },
        required: ['backupId'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.backupId, 'backupId');
        return service.restore(args.backupId);
      },
    }),
    tool({
      name: 'game_discover_config',
      description:
        '自动查找游戏的配置文件：先做本地探测与结构验证；本地置信度不足时，由内置 Agent 上网搜索并用本地工具复核。网页只产生假设，必须通过本地验证。只读，不修改游戏文件。',
      parameters: {
        type: 'object',
        properties: {
          gameId: { type: 'string', description: '游戏 id。' },
          allowWeb: {
            type: 'boolean',
            description: '是否允许 Agent 联网研究，默认 true；false 时只做本地探测。',
          },
          forceAgent: {
            type: 'boolean',
            description: '本地已有高置信候选时仍运行 Agent，默认 false。',
          },
          webFirst: {
            type: 'boolean',
            description: '要求 Agent 先搜索并抓取网页，再结合本地验证提交，默认 false。',
          },
        },
        required: ['gameId'],
        additionalProperties: false,
      },
      timeoutMs: 120_000,
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        const discovery = await service.discoverConfig(args.gameId, {
          allowWeb: args.allowWeb !== false,
          forceAgent: args.forceAgent === true,
          webFirst: args.webFirst === true,
        });
        return {
          gameId: discovery.gameId,
          runId: discovery.runId,
          usedAgent: discovery.usedAgent,
          degraded: discovery.degraded,
          durationMs: discovery.durationMs,
          verifiedPath: discovery.verifiedPath,
          best: discovery.best,
          candidates: discovery.candidates.map((candidate) => ({
            path: candidate.path,
            confidence: candidate.confidence,
            grade: candidate.grade,
            source: candidate.source,
            verified: candidate.verified,
            modifiedAt: candidate.modifiedAt,
            evidence: candidate.evidence.slice(0, 8),
          })),
          notes: discovery.notes,
        };
      },
    }),
    tool({
      name: 'game_confirm_config_path',
      description:
        '把一条已发现的配置路径记录为用户确认的路径。会重新做本地验证并拒绝低分或不安全的路径；不修改游戏文件。',
      parameters: {
        type: 'object',
        properties: {
          gameId: { type: 'string', description: '游戏 id。' },
          path: { type: 'string', description: '要确认的配置文件绝对路径。' },
          note: { type: 'string', description: '可选：确认依据。' },
        },
        required: ['gameId', 'path'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        requireString(args.path, 'path');
        return service.confirmConfigPath(args.gameId, args.path, args.note);
      },
    }),
    tool({
      name: 'game_get_agent_run',
      description:
        '查看一次配置发现 Agent 运行的审计记录：每一步工具调用、搜索查询、抓取 URL、token 用量与结论。只读。',
      parameters: {
        type: 'object',
        properties: { runId: { type: 'string', description: 'game_discover_config 返回的 runId。' } },
        required: ['runId'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.runId, 'runId');
        const run = await service.getAgentRun(args.runId);
        if (!run) throw new Error(`找不到 Agent 运行记录 ${args.runId}。`);
        return run;
      },
    }),
    tool({
      name: 'game_learn',
      description:
        '学习游戏的画质配置键：snapshot 记录基线；你在游戏内改设置并退出后，diff 找出游戏自己写入的键；status 查看已学习的键与状态。只读。',
      parameters: {
        type: 'object',
        properties: {
          gameId: { type: 'string', description: '游戏 id。' },
          action: {
            type: 'string',
            enum: ['snapshot', 'diff', 'status'],
            description: 'snapshot=记录基线；diff=对比并学习；status=查看学习结果。',
          },
        },
        required: ['gameId', 'action'],
        additionalProperties: false,
      },
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        const action = String(args.action);
        if (action === 'snapshot') {
          const result = await service.learnSnapshot(args.gameId);
          return { action, hash: result.hash, keys: result.valuesCount, at: result.at };
        }
        if (action === 'diff') {
          const result = await service.learnDiff(args.gameId);
          return {
            action,
            baselineAt: result.baselineAt,
            changes: result.changes.slice(0, 40),
            learned: result.learned.map((key) => ({
              section: key.section,
              key: key.key,
              category: key.category,
              state: key.state,
              currentValue: key.currentValue,
              observedValues: key.observedValues,
            })),
          };
        }
        const learning = await service.getLearning(args.gameId);
        return {
          action: 'status',
          baselineAt: learning?.baseline?.at ?? null,
          keys: Object.values(learning?.keys ?? {}).map((key) => ({
            key: key.key,
            section: key.section,
            category: key.category,
            state: key.state,
            currentValue: key.currentValue,
          })),
          trials: (learning?.trials ?? []).slice(0, 5).map((trial) => ({
            id: trial.id,
            state: trial.state,
            createdAt: trial.createdAt,
            changes: trial.changes,
          })),
        };
      },
    }),
    tool({
      name: 'game_trial',
      description:
        '对已学习的键做试运行：preview 生成计划；apply 写入（需审批）；游戏退出后 verify 检查游戏是否保留；rollback 恢复备份。写入有备份与哈希校验。',
      parameters: {
        type: 'object',
        properties: {
          gameId: { type: 'string', description: '游戏 id。' },
          action: {
            type: 'string',
            enum: ['preview', 'apply', 'verify', 'rollback'],
            description: 'preview/apply/verify/rollback。',
          },
          preset: {
            type: 'string',
            enum: ['performance', 'balanced', 'quality'],
            description: 'preview 使用的档位，默认 balanced。',
          },
          planId: { type: 'string', description: 'preview 返回的计划 id（apply 需要）。' },
          trialId: { type: 'string', description: '试运行 id（verify/rollback 可选）。' },
        },
        required: ['gameId', 'action'],
        additionalProperties: false,
      },
      timeoutMs: 120_000,
      run: async (args) => {
        requireString(args.gameId, 'gameId');
        const action = String(args.action);
        if (action === 'preview') {
          const result = await service.previewTrial(args.gameId, {
            preset: args.preset,
          });
          return {
            action,
            planId: result.plan.id,
            expiresAt: result.plan.expiresAt,
            changes: result.changes,
            warnings: result.warnings,
          };
        }
        if (action === 'apply') {
          requireString(args.planId, 'planId');
          const result = await service.applyTrial(args.planId);
          return { action, result: result.result, trialId: result.trial?.id ?? null };
        }
        if (action === 'verify') {
          const result = await service.verifyTrial(args.gameId, args.trialId);
          return {
            action,
            trial: result.trial,
            honored: result.honored,
            reverted: result.reverted,
            restored: result.restored,
          };
        }
        requireString(args.trialId, 'trialId');
        const result = await service.rollbackTrial(args.gameId, args.trialId);
        return { action, result };
      },
    }),
  ];
}

function requireString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`缺少必填参数 ${field}。`);
  }
}

/** Register every Game Tuner tool with the DSH tool service. */
export function registerTools(ctx, service) {
  for (const definition of createToolDefinitions(service)) {
    ctx.effect(() => ctx.tools.register(definition));
  }
}

/** Ask the user before any write tool runs; the pipeline owns the dialog. */
export function registerApprovalGate(ctx) {
  ctx.effect(() =>
    ctx.on('tools/pre-execute', (exec, next) => {
      const args = exec.arguments;
      const needsApproval =
        WRITE_TOOLS.has(exec.name) ||
        (exec.name === 'game_trial' && args && args.action === 'apply');
      if (!needsApproval) return next();
      return {
        kind: 'ask',
        reason: `${exec.name} 会修改本机游戏配置文件`,
        displayReason: {
          en: 'Game Tuner wants to modify a game configuration file on this PC. Review the change before allowing it.',
          zh: 'Game Tuner 请求修改本机的游戏配置文件，请先确认修改内容再批准。',
        },
      };
    }),
  );
}

/** Mount the read-only HTTP API consumed by the Web UI. */
function registerHttpApi(ctx, service) {
  const handler = createApiHandler(service);
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/game-tuner/api', handler }));
}

export function apply(ctx, config) {
  const service = new GameTunerService({
    knowledgeDir: resolveKnowledgeDir(config),
    ...(typeof config?.dataDir === 'string' ? { dataDir: config.dataDir } : {}),
    web: createDshWebPort(ctx.web),
    // The tool pipeline already asked the user before execute runs; this
    // gateway only confirms that fact to the executor.
    approval: {
      request: async () => ({ status: 'approved', detail: 'DSH 工具管道已批准本次调用。' }),
    },
  });

  registerApprovalGate(ctx);
  registerTools(ctx, service);
  registerHttpApi(ctx, service);

  // Warm the read-only caches in the background; failures stay in the tool output.
  void service
    .init()
    .then(() => service.getHardware())
    .catch((error) => ctx.logger?.warn?.(`game-tuner: 预热失败：${String(error)}`));

  ctx.logger?.info?.(`game-tuner: 已注册工具并挂载 UI API（数据目录 ${service.dataDir}）。`);
}

/** Re-exported for tests and for the UI's static typing. */
export { GameTunerService, scoreHardware, hardwareSummary };
