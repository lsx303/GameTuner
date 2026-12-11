#!/usr/bin/env node
/**
 * Game Tuner CLI.
 *
 * The same service the DSH tools use, exposed for local verification. Writes
 * require `--approve`, which represents an explicit human decision; without it
 * the approval gateway reports "unavailable" and the executor refuses.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GameTunerService } from './service.js';
import { createWebPortFromEnv } from './agent/web-providers.js';
import type { ApprovalGateway, PresetId } from './index.js';

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { command: positional.shift() ?? 'help', positional, flags };
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function repoKnowledgeDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', '..', 'knowledge', 'games');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === 'help' || args.command === '--help') {
    process.stdout.write(
      [
        'Game Tuner CLI',
        '',
        '用法：',
        '  game-tuner hardware [--refresh]',
        '  game-tuner scan [--refresh]',
        '  game-tuner list',
        '  game-tuner profile <gameId>',
        '  game-tuner analyze <gameId>',
        '  game-tuner recommend <gameId> [--preset performance|balanced|quality]',
        '  game-tuner preview <gameId> [--preset ...]',
        '  game-tuner discover <gameId> [--no-web]',
        '  game-tuner confirm <gameId> <path> [--note "..."]',
        '  game-tuner run <runId>',
        '  game-tuner apply <planId> [--approve]',
        '  game-tuner backups',
        '  game-tuner restore <backupId> [--approve]',
        '  game-tuner logs',
        '',
        '写入类命令默认被拒绝：必须显式传入 --approve。',
      ].join('\n') + '\n',
    );
    return;
  }

  const approval: ApprovalGateway = {
    request: async (request) => {
      if (args.flags.approve === true) {
        return { status: 'approved', detail: 'CLI 显式 --approve' };
      }
      return {
        status: 'unavailable',
        detail: `CLI 未提供 --approve，拒绝写入 ${request.filePath}。`,
      };
    },
  };

  const service = new GameTunerService({
    knowledgeDir: typeof args.flags.knowledge === 'string' ? args.flags.knowledge : repoKnowledgeDir(),
    approval,
    ...(args.flags.provider === 'rules' ? { provider: null } : {}),
    ...(args.flags['no-web'] === true ? { web: null } : { web: createWebPortFromEnv() }),
  });
  await service.init();

  switch (args.command) {
    case 'hardware': {
      print(await service.getHardware({ refresh: args.flags.refresh === true }));
      return;
    }
    case 'scan': {
      print(await service.scanInstalledGames({ refresh: args.flags.refresh === true }));
      return;
    }
    case 'list': {
      print(await service.listGames());
      return;
    }
    case 'profile': {
      const gameId = args.positional[0];
      if (!gameId) throw new Error('缺少 gameId。');
      print(await service.readProfile(gameId));
      return;
    }
    case 'analyze': {
      const gameId = args.positional[0];
      if (!gameId) throw new Error('缺少 gameId。');
      print(await service.analyze(gameId));
      return;
    }
    case 'recommend':
    case 'preview': {
      const gameId = args.positional[0];
      if (!gameId) throw new Error('缺少 gameId。');
      const preset = (typeof args.flags.preset === 'string' ? args.flags.preset : 'balanced') as PresetId;
      print(
        args.command === 'recommend'
          ? await service.recommend(gameId, preset)
          : await service.previewPatch(gameId, preset),
      );
      return;
    }
    case 'discover': {
      const gameId = args.positional[0];
      if (!gameId) throw new Error('缺少 gameId。');
      print(
        await service.discoverConfig(gameId, {
          allowWeb: args.flags['no-web'] !== true,
          forceAgent: args.flags.force === true,
          webFirst: args.flags['web-first'] === true,
        }),
      );
      return;
    }
    case 'confirm': {
      const gameId = args.positional[0];
      const target = args.positional[1];
      if (!gameId || !target) throw new Error('用法：confirm <gameId> <path>');
      print(
        await service.confirmConfigPath(
          gameId,
          target,
          typeof args.flags.note === 'string' ? args.flags.note : undefined,
        ),
      );
      return;
    }
    case 'run': {
      const runId = args.positional[0];
      if (!runId) throw new Error('缺少 runId。');
      print(await service.getAgentRun(runId));
      return;
    }
    case 'apply': {
      const planId = args.positional[0];
      if (!planId) throw new Error('缺少 planId。');
      print(await service.applyPatch(planId));
      return;
    }
    case 'restore': {
      const backupId = args.positional[0];
      if (!backupId) throw new Error('缺少 backupId。');
      print(await service.restore(backupId));
      return;
    }
    case 'backups': {
      print(await service.listBackups());
      return;
    }
    case 'logs': {
      print(await service.listLogs(Number(args.flags.limit ?? 30)));
      return;
    }
    default: {
      throw new Error(`未知命令：${args.command}`);
    }
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
});
