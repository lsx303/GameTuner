import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GameTunerService } from '../src/service.js';
import type { CommandRunner } from '../src/index.js';
import { makeTempDir, readText, removeAll, writeText } from './helpers.js';

afterEach(removeAll);

const INI = [
  '[/Script/Engine.GameUserSettings]',
  'sg.TextureQuality=3',
  'sg.ShadowQuality=3',
  'FrameRateLimit=0.000000',
  '[/Script/Phoenix.PhoenixGameSettings]',
  'LastGPUBenchmarkSteps=1',
  'LastGPUBenchmarkSteps=2',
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

async function setup(): Promise<{
  service: GameTunerService;
  gameId: string;
  configFile: string;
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

  const service = new GameTunerService({
    dataDir,
    knowledgeDir,
    env,
    runner,
    approval: { request: async () => ({ status: 'approved' }) },
  });
  await service.init();
  const scan = await service.scanInstalledGames({ refresh: true });
  return { service, gameId: scan.games[0]?.id ?? '', configFile };
}

const SECTION = '/Script/Engine.GameUserSettings';

describe('learning from the game itself', () => {
  it('learns keys the game wrote and categorises them', async () => {
    const { service, gameId, configFile } = await setup();
    await service.learnSnapshot(gameId);

    // Simulate the game rewriting a setting on exit.
    await writeText(configFile, INI.replace('sg.ShadowQuality=3', 'sg.ShadowQuality=2'));

    const diff = await service.learnDiff(gameId);
    expect(diff.changes).toHaveLength(1);
    expect(diff.changes[0]?.key).toBe('sg.ShadowQuality');
    expect(diff.changes[0]?.before).toBe('3');
    expect(diff.changes[0]?.after).toBe('2');
    expect(diff.learned[0]?.category).toBe('shadow');
    expect(diff.learned[0]?.state).toBe('candidate');

    const learning = await service.getLearning(gameId);
    expect(Object.keys(learning?.keys ?? {})).toContain(`${SECTION}::sg.ShadowQuality`);
  });

  it('refuses to trial a key it never observed', async () => {
    const { service, gameId } = await setup();
    await service.learnSnapshot(gameId);
    await expect(
      service.previewTrial(gameId, {
        changes: [{ section: SECTION, key: 'sg.TextureQuality', before: '3', after: '2' }],
      }),
    ).rejects.toThrow(/学习/);
  });
});

describe('trial run', () => {
  async function learned(): Promise<{
    service: GameTunerService;
    gameId: string;
    configFile: string;
  }> {
    const fixture = await setup();
    await fixture.service.learnSnapshot(fixture.gameId);
    await writeText(
      fixture.configFile,
      INI.replace('sg.ShadowQuality=3', 'sg.ShadowQuality=2'),
    );
    await fixture.service.learnDiff(fixture.gameId);
    return fixture;
  }

  it('writes, waits for the game, and marks honored values', async () => {
    const { service, gameId, configFile } = await learned();
    const preview = await service.previewTrial(gameId, {
      changes: [{ section: SECTION, key: 'sg.ShadowQuality', before: '2', after: '1' }],
    });
    expect(preview.plan.operations).toHaveLength(1);

    const applied = await service.applyTrial(preview.plan.id);
    expect(applied.result.ok).toBe(true);
    expect(applied.trial?.state).toBe('pending');
    expect(await readText(configFile)).toContain('sg.ShadowQuality=1');

    // The game keeps the value on exit.
    const verified = await service.verifyTrial(gameId);
    expect(verified.reverted).toHaveLength(0);
    expect(verified.honored).toHaveLength(1);
    expect(verified.trial.state).toBe('honored');

    const learning = await service.getLearning(gameId);
    expect(learning?.keys[`${SECTION}::sg.ShadowQuality`]?.state).toBe('honored');
  });

  it('detects a revert, marks the key rejected and restores the backup', async () => {
    const { service, gameId, configFile } = await learned();
    const preview = await service.previewTrial(gameId, {
      changes: [{ section: SECTION, key: 'sg.ShadowQuality', before: '2', after: '1' }],
    });
    const applied = await service.applyTrial(preview.plan.id);
    expect(applied.result.ok).toBe(true);
    expect(await readText(configFile)).toContain('sg.ShadowQuality=1');

    // Simulate the game restoring its own value on exit.
    await writeText(configFile, INI.replace('sg.ShadowQuality=3', 'sg.ShadowQuality=2'));

    const verified = await service.verifyTrial(gameId);
    expect(verified.reverted).toHaveLength(1);
    expect(verified.trial.state).toBe('rejected');
    expect(verified.restored?.ok).toBe(true);

    const learning = await service.getLearning(gameId);
    expect(learning?.keys[`${SECTION}::sg.ShadowQuality`]?.state).toBe('rejected');
    // The backup (pre-trial state) is back in place.
    expect(await readText(configFile)).toContain('sg.ShadowQuality=2');
  });

  it('allows editing a section even when another section has duplicate keys', async () => {
    const { service, gameId, configFile } = await learned();
    const preview = await service.previewTrial(gameId, {
      changes: [{ section: SECTION, key: 'sg.ShadowQuality', before: '2', after: '1' }],
    });
    const applied = await service.applyTrial(preview.plan.id);
    expect(applied.result.ok).toBe(true);

    const text = await readText(configFile);
    expect(text).toContain('sg.ShadowQuality=1');
    // Unrelated duplicate keys are preserved byte-for-byte.
    expect(text.match(/LastGPUBenchmarkSteps=1/g)).toHaveLength(1);
    expect(text.match(/LastGPUBenchmarkSteps=2/g)).toHaveLength(1);
  });

  it('rolls a trial back explicitly', async () => {
    const { service, gameId, configFile } = await learned();
    const preview = await service.previewTrial(gameId, {
      changes: [{ section: SECTION, key: 'sg.ShadowQuality', before: '2', after: '1' }],
    });
    const applied = await service.applyTrial(preview.plan.id);
    expect(applied.result.ok).toBe(true);

    const restored = await service.rollbackTrial(gameId, applied.trial!.id);
    expect(restored.ok).toBe(true);
    expect(await readText(configFile)).toContain('sg.ShadowQuality=2');
  });

  it('authorises game_apply_patch with learned keys instead of a whitelist', async () => {
    const { service, gameId, configFile } = await learned();
    const preview = await service.previewPatch(gameId, 'performance');
    expect(preview.writeAllowed).toBe(true);
    expect(preview.plan).not.toBeNull();
    expect(preview.plan?.operations).toHaveLength(1);

    const applied = await service.applyPatch(preview.plan!.id);
    expect(applied.ok).toBe(true);
    expect(await readText(configFile)).toContain('sg.ShadowQuality=1');
  });
});
