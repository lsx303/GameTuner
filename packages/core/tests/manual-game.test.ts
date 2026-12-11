import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GameTunerService } from '../src/service.js';
import type { CommandRunner } from '../src/index.js';
import { makeTempDir, removeAll, writeText } from './helpers.js';

afterEach(removeAll);

const runner: CommandRunner = {
  run: async () => ({ code: 0, stdout: '[]', stderr: '' }),
};

async function setup() {
  const base = await makeTempDir();
  const installDir = path.join(base, 'Games', 'My UE Game');
  const configDir = path.join(base, 'LocalAppData', 'MyUEGame', 'Saved', 'Config', 'WindowsNoEditor');
  await writeText(path.join(installDir, 'MyGame.uproject'), JSON.stringify({ EngineAssociation: '5.3' }));
  await writeText(
    path.join(installDir, 'Binaries', 'Win64', 'MyGame-Win64-Shipping.exe'),
    'MZ',
  );
  await writeText(path.join(configDir, 'GameUserSettings.ini'), '[/Script/Engine.GameUserSettings]\r\nsg.ShadowQuality=2\r\n');

  const service = new GameTunerService({
    dataDir: path.join(base, 'data'),
    knowledgeDir: path.join(base, 'knowledge'),
    env: {
      LOCALAPPDATA: path.join(base, 'LocalAppData'),
      USERPROFILE: path.join(base, 'User'),
      ProgramData: path.join(base, 'ProgramData'),
      ProgramFiles: path.join(base, 'ProgramFiles'),
      'ProgramFiles(x86)': path.join(base, 'ProgramFilesX86'),
    } as unknown as NodeJS.ProcessEnv,
    runner,
    approval: { request: async () => ({ status: 'approved' }) },
  });
  await service.init();
  return { service, installDir, configDir, base };
}

describe('manual games', () => {
  it('adds a game without a launcher manifest and reads its config', async () => {
    const { service, installDir, configDir } = await setup();
    const game = await service.addManualGame({
      name: 'My UE Game',
      installDir,
      configDir,
    });

    expect(game.id.startsWith('path:')).toBe(true);
    expect(game.discoveredBy).toContain('manual');
    expect(game.verifiedConfig).toBe(true);
    expect(game.configRoots).toEqual([configDir]);

    const list = await service.listGames();
    expect(list.map((entry) => entry.id)).toContain(game.id);

    const profile = await service.readProfile(game.id);
    expect(profile.configFile?.path).toBe(path.join(configDir, 'GameUserSettings.ini'));
    expect(profile.game.name).toBe('My UE Game');
  });

  it('rejects an executable outside the install directory', async () => {
    const { service, installDir, base } = await setup();
    const outside = path.join(base, 'outside.exe');
    await writeText(outside, 'MZ');
    await expect(
      service.addManualGame({ installDir, executable: outside }),
    ).rejects.toThrow(/必须位于安装目录内/);
  });

  it('removes a manual game but keeps launcher games', async () => {
    const { service, installDir } = await setup();
    const game = await service.addManualGame({ name: 'Manual', installDir });
    await service.removeManualGame(game.id);
    const list = await service.listGames();
    expect(list.map((entry) => entry.id)).not.toContain(game.id);
  });
});
