/**
 * Host-only Game Tuner bundle for the SDK runtime.
 *
 * The SDK profile has no Web server and no `ctx.web`; the discovery agent uses
 * the keyless public web port instead. Everything else (tools, approval gate,
 * executor, knowledge) comes from the shared packages.
 */
import { GameTunerService, createPublicWebPort } from '@game-tuner/core';
import {
  registerApprovalGate,
  registerTools,
  resolveKnowledgeDir,
} from '@game-tuner/dsh-bundle';

export const name = 'game-tuner-agent';
export const inject = ['tools'];

export function apply(ctx, config) {
  const service = new GameTunerService({
    knowledgeDir: resolveKnowledgeDir(config),
    ...(typeof config?.dataDir === 'string' ? { dataDir: config.dataDir } : {}),
    web: createPublicWebPort(),
    // The SDK host answers approval/request before the tool body executes.
    approval: {
      request: async () => ({ status: 'approved', detail: 'SDK 审批已通过。' }),
    },
  });

  registerApprovalGate(ctx);
  registerTools(ctx, service);

  void service
    .init()
    .then(() => service.getHardware())
    .catch((error) => ctx.logger?.warn?.(`game-tuner-agent: 预热失败：${String(error)}`));

  ctx.logger?.info?.(`game-tuner-agent: 已注册游戏工具（数据目录 ${service.dataDir}）。`);
}
