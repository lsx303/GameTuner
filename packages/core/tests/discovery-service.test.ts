import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GameTunerService } from '../src/service.js';
import type { CommandRunner } from '../src/index.js';
import type { ChatCompletion, ChatProvider } from '../src/agent/types.js';
import { makeTempDir, readText, removeAll, writeText } from './helpers.js';

afterEach(removeAll);

const INI = [
  '[/Script/Engine.GameUserSettings]',
  'sg.TextureQuality=3',
  'sg.ShadowQuality=2',
  'FrameRateLimit=0.000000',
  '',
].join('\r\n');

const runner: CommandRunner = {
  run: async (_file, args) => {
    const script = args[args.length - 1] ?? '';
    if (script.includes('Win32_Processor')) {
      return {
        code: 0,
        stdout: JSON.stringify({
          cpu: { name: 'Test CPU', cores: 8, logicalProcessors: 16, maxClockMhz: 4000 },
          memory: { totalBytes: 32 * 1024 ** 3, availableBytes: 16 * 1024 ** 3 },
          os: null,
          gpus: [{ name: 'NVIDIA GeForce RTX 4070', vendor: 'NVIDIA', vramBytes: 12 * 1024 ** 3 }],
        }),
        stderr: '',
      };
    }
    return { code: 0, stdout: '[]', stderr: '' };
  },
};

class SubmitProvider implements ChatProvider {
  readonly id = 'fake';
  readonly model = 'fake';
  calls = 0;

  async complete(): Promise<ChatCompletion> {
    this.calls += 1;
    return {
      content: null,
      toolCalls: [
        {
          id: 'call-1',
          name: 'submit_hypotheses',
          arguments: {
            hypotheses: [
              {
                template: 'Saved/Config/WindowsNoEditor/GameUserSettings.ini',
                rationale: '官方文档',
                confidence: 0.9,
              },
            ],
          },
        },
      ],
    };
  }
}

async function setup(): Promise<{
  service: GameTunerService;
  gameId: string;
  configFile: string;
  configDir: string;
}> {
  const base = await makeTempDir();
  const programFiles = path.join(base, 'ProgramFiles');
  const library = path.join(base, 'Library');
  const installDir = path.join(library, 'steamapps', 'common', 'TestGame');
  const localAppData = path.join(base, 'LocalAppData');
  const configDir = path.join(localAppData, 'TestGame', 'Saved', 'Config', 'WindowsNoEditor');
  const configFile = path.join(configDir, 'GameUserSettings.ini');
  const knowledgeDir = path.join(base, 'knowledge');
  const dataDir = path.join(base, 'data');

  await writeText(path.join(installDir, 'TestGame.uproject'), JSON.stringify({ EngineAssociation: '5.3' }));
  await writeText(path.join(installDir, 'Binaries', 'Win64', 'TestGame-Win64-Shipping.exe'), 'MZ');
  await writeText(configFile, INI);
  await writeText(
    path.join(programFiles, 'Steam', 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders"\n{\n  "0"\n  {\n    "path" "${library.replace(/\\/g, '\\\\')}"\n  }\n}\n`,
  );
  await writeText(
    path.join(library, 'steamapps', 'appmanifest_1.acf'),
    '"AppState"\n{\n  "appid" "1"\n  "name" "Test Game"\n  "installdir" "TestGame"\n}\n',
  );

  const env = {
    ProgramFiles: programFiles,
    ProgramData: path.join(base, 'ProgramData'),
    LOCALAPPDATA: localAppData,
    USERPROFILE: path.join(base, 'User'),
  } as unknown as NodeJS.ProcessEnv;

  const service = new GameTunerService({ dataDir, knowledgeDir, env, runner });
  await service.init();
  const scan = await service.scanInstalledGames({ refresh: true });
  return { service, gameId: scan.games[0]?.id ?? '', configFile, configDir };
}

describe('config discovery through the service', () => {
  it('finds and verifies the config without the agent', async () => {
    const { service, gameId, configFile } = await setup();
    const result = await service.discoverConfig(gameId, { allowWeb: false });

    expect(result.usedAgent).toBe(false);
    expect(result.runId).toBeNull();
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.best?.path.toLowerCase()).toBe(configFile.toLowerCase());
    expect(result.best?.confidence).toBeGreaterThanOrEqual(75);
    expect(result.best?.grade).toBe('high');
    expect(result.notes.join(' ')).toContain('仅本地');
  });

  it('confirms a path and persists it', async () => {
    const { service, gameId, configFile } = await setup();
    await service.discoverConfig(gameId, { allowWeb: false });

    const confirmed = await service.confirmConfigPath(gameId, configFile, '真机确认');
    expect(confirmed.ok).toBe(true);
    expect(confirmed.record.verifiedPath?.toLowerCase()).toBe(configFile.toLowerCase());

    const stored = await service.getConfigPaths(gameId);
    expect(stored?.verifiedPath?.toLowerCase()).toBe(configFile.toLowerCase());
    expect(stored?.candidates.some((candidate) => candidate.verified)).toBe(true);
  });

  it('rejects confirming a weak or unsafe path', async () => {
    const { service, gameId, configDir } = await setup();
    const projectDir = path.resolve(configDir, '..', '..', '..', '..');
    const weak = path.join(projectDir, 'notes.ini');
    await writeText(weak, 'bUseVSync=False\r\n');

    const rejected = await service.confirmConfigPath(gameId, weak);
    expect(rejected.ok).toBe(false);
    expect(rejected.reason).toBeTruthy();

    const outside = path.join(await makeTempDir(), 'GameUserSettings.ini');
    await writeText(outside, INI);
    const unsafe = await service.confirmConfigPath(gameId, outside);
    expect(unsafe.ok).toBe(false);
  });

  it('runs the agent when forced and stores an auditable run', async () => {
    const { service, gameId } = await setup();
    const provider = new SubmitProvider();

    const result = await service.discoverConfig(gameId, {
      allowWeb: true,
      forceAgent: true,
      provider,
      web: null,
    });

    expect(result.usedAgent).toBe(true);
    expect(result.runId).toBeTruthy();
    const run = await service.getAgentRun(result.runId as string);
    expect(run?.verdict).toBe('found');
    expect(run?.provider).toBe('fake');
    expect(run?.steps.some((step) => step.tool === 'submit_hypotheses')).toBe(true);

    // The submitted template is expanded and re-verified locally.
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates[0]?.evidence.join(' ')).toContain('Agent');
  });

  it('keeps working when the provider fails', async () => {
    const { service, gameId } = await setup();
    const failing: ChatProvider = {
      id: 'fake',
      model: 'fake',
      complete: async () => {
        throw new Error('AUTH: bad key');
      },
    };

    const result = await service.discoverConfig(gameId, {
      allowWeb: true,
      forceAgent: true,
      provider: failing,
      web: null,
    });

    expect(result.degraded).toBe(true);
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.notes.join(' ')).toContain('AUTH');
    expect(await readText(result.candidates[0]!.path)).toContain('sg.TextureQuality');
  });
});
