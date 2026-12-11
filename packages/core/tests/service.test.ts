import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GameTunerService } from '../src/service.js';
import type { ApprovalGateway, CommandRunner } from '../src/index.js';
import { fileExists, makeTempDir, readText, removeAll, writeText } from './helpers.js';

afterEach(removeAll);

const HARDWARE_JSON = JSON.stringify({
  cpu: { name: 'AMD Ryzen 7 7800X3D', cores: 8, logicalProcessors: 16, maxClockMhz: 4200 },
  memory: { totalBytes: 32 * 1024 ** 3, availableBytes: 20 * 1024 ** 3 },
  os: { caption: 'Windows 11', version: '10.0.22631', build: '22631', architecture: '64-bit' },
  gpus: [
    { name: 'NVIDIA GeForce RTX 4070', vendor: 'NVIDIA', driverVersion: '1', vramBytes: 12 * 1024 ** 3 },
  ],
});

const approve: ApprovalGateway = { request: async () => ({ status: 'approved' }) };
const unavailable: ApprovalGateway = { request: async () => ({ status: 'unavailable' }) };

function runnerFor(processes: unknown[] = []): CommandRunner {
  return {
    run: async (_file, args) => {
      const script = args[args.length - 1] ?? '';
      if (script.includes('Win32_Processor')) {
        return { code: 0, stdout: HARDWARE_JSON, stderr: '' };
      }
      if (script.includes('Win32_Process')) {
        return { code: 0, stdout: JSON.stringify(processes), stderr: '' };
      }
      return { code: 0, stdout: '[]', stderr: '' };
    },
  };
}

const GAME_INI = [
  '[/Script/Engine.GameUserSettings]',
  'sg.TextureQuality=3',
  'sg.ShadowQuality=3',
  'FrameRateLimit=0.000000',
  'bUseVSync=False',
  '',
].join('\r\n');

const KNOWLEDGE = {
  schemaVersion: 1,
  id: 'test-game',
  name: 'Test Game',
  engine: 'unreal5',
  engineVersions: ['5.3'],
  match: { exeNames: ['TestGame-Win64-Shipping.exe'], steamAppIds: ['12345'], projectNames: ['TestGame'] },
  configFiles: [{ kind: 'GameUserSettings', relativePath: 'GameUserSettings.ini' }],
  settings: [
    {
      section: '/Script/Engine.GameUserSettings',
      key: 'sg.TextureQuality',
      label: '纹理质量',
      kind: 'int',
      min: 0,
      max: 3,
      tiers: { low: '0', medium: '1', high: '2', epic: '3' },
      source: 'test',
    },
    {
      section: '/Script/Engine.GameUserSettings',
      key: 'sg.ShadowQuality',
      label: '阴影质量',
      kind: 'int',
      min: 0,
      max: 3,
      tiers: { low: '0', medium: '1', high: '2', epic: '3' },
      source: 'test',
    },
    {
      section: '/Script/Engine.GameUserSettings',
      key: 'FrameRateLimit',
      label: '帧率上限',
      kind: 'float',
      min: 0,
      max: 1000,
      tiers: { low: '60', medium: '120', high: '0', epic: '0' },
      source: 'test',
    },
  ],
  verified: true,
  verifiedAt: '2026-01-01T00:00:00.000Z',
  verifiedBy: 'test-suite',
  evidence: 'unit test fixture',
  notes: 'fixture',
};

interface Fixture {
  service: GameTunerService;
  configFile: string;
  installDir: string;
  gameId: string;
  dataDir: string;
}

async function setup(options: {
  approval?: ApprovalGateway;
  knowledge?: unknown;
  running?: boolean;
} = {}): Promise<Fixture> {
  const base = await makeTempDir();
  const programFiles = path.join(base, 'ProgramFiles');
  const steamRoot = path.join(programFiles, 'Steam');
  const library = path.join(base, 'Library');
  const installDir = path.join(library, 'steamapps', 'common', 'TestGame');
  const localAppData = path.join(base, 'LocalAppData');
  const configDir = path.join(localAppData, 'TestGame', 'Saved', 'Config', 'WindowsNoEditor');
  const configFile = path.join(configDir, 'GameUserSettings.ini');
  const knowledgeDir = path.join(base, 'knowledge');
  const dataDir = path.join(base, 'data');

  await writeText(path.join(installDir, 'TestGame.uproject'), JSON.stringify({ EngineAssociation: '5.3' }));
  await writeText(path.join(installDir, 'Binaries', 'Win64', 'TestGame-Win64-Shipping.exe'), 'MZ');
  await writeText(path.join(installDir, 'Content', 'Paks', 'global.utoc'), 'x');
  await writeText(configFile, GAME_INI);

  await writeText(
    path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders"\n{\n  "0"\n  {\n    "path" "${library.replace(/\\/g, '\\\\')}"\n  }\n}\n`,
  );
  await writeText(
    path.join(library, 'steamapps', 'appmanifest_12345.acf'),
    '"AppState"\n{\n  "appid" "12345"\n  "name" "Test Game"\n  "installdir" "TestGame"\n}\n',
  );
  await writeText(
    path.join(knowledgeDir, 'test-game.json'),
    JSON.stringify(options.knowledge ?? KNOWLEDGE, null, 2),
  );

  const processes = options.running
    ? [
        {
          pid: 4321,
          name: 'TestGame-Win64-Shipping.exe',
          executablePath: path.join(installDir, 'Binaries', 'Win64', 'TestGame-Win64-Shipping.exe'),
        },
      ]
    : [];
  const env = {
    ProgramFiles: programFiles,
    ProgramData: path.join(base, 'ProgramData'),
    LOCALAPPDATA: localAppData,
    USERPROFILE: base,
  } as unknown as NodeJS.ProcessEnv;

  const service = new GameTunerService({
    dataDir,
    knowledgeDir,
    env,
    runner: runnerFor(processes),
    approval: options.approval ?? approve,
  });
  await service.init();
  const scan = await service.scanInstalledGames({ refresh: true });

  return { service, configFile, installDir, gameId: scan.games[0]?.id ?? '', dataDir };
}

describe('GameTunerService end to end', () => {
  it('scans, identifies and locates the config file', async () => {
    const fixture = await setup();
    expect(fixture.gameId).toBe('steam:12345');

    const profile = await fixture.service.readProfile(fixture.gameId);
    expect(profile.game.engine).toBe('unreal5');
    expect(profile.game.engineVersion).toBe('5.3');
    expect(profile.configFile?.path.toLowerCase()).toBe(fixture.configFile.toLowerCase());
    expect(profile.values['/Script/Engine.GameUserSettings::sg.TextureQuality']).toBe('3');
    expect(profile.whitelistStatus.verified).toBe(true);
  });

  it('previews a writable plan and applies it after approval', async () => {
    const fixture = await setup();
    const preview = await fixture.service.previewPatch(fixture.gameId, 'balanced');
    expect(preview.writeAllowed).toBe(true);
    expect(preview.refusal).toBeNull();
    expect(preview.plan).not.toBeNull();
    expect(preview.operations.length).toBeGreaterThan(0);

    const result = await fixture.service.applyPatch((preview.plan as { id: string }).id);
    expect(result.ok).toBe(true);
    const text = await readText(fixture.configFile);
    expect(text).toContain('sg.TextureQuality=2');
    expect(text).toContain('sg.ShadowQuality=1');
    expect(text).toContain('FrameRateLimit=120');
    expect(text).toContain('bUseVSync=False');
  });

  it('refuses to apply when approval is unavailable', async () => {
    const fixture = await setup({ approval: unavailable });
    const preview = await fixture.service.previewPatch(fixture.gameId, 'balanced');
    expect(preview.plan).not.toBeNull();

    const result = await fixture.service.applyPatch((preview.plan as { id: string }).id);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('APPROVAL_UNAVAILABLE');
    expect(await readText(fixture.configFile)).toBe(GAME_INI);
  });

  it('falls back to learning mode when the whitelist is unverified', async () => {
    const fixture = await setup({
      knowledge: { ...KNOWLEDGE, verified: false, verifiedAt: null, verifiedBy: null, evidence: '' },
    });
    const preview = await fixture.service.previewPatch(fixture.gameId, 'balanced');
    expect(preview.writeAllowed).toBe(false);
    expect(preview.plan).toBeNull();
    expect(preview.refusal).toContain('学习');
  });

  it('explains that an unmatched game needs learning before writing', async () => {
    const fixture = await setup({
      knowledge: { ...KNOWLEDGE, match: { steamAppIds: ['999999'] } },
    });
    const preview = await fixture.service.previewPatch(fixture.gameId, 'balanced');
    expect(preview.writeAllowed).toBe(false);
    expect(preview.plan).toBeNull();
    expect(preview.refusal).toContain('学习');
  });

  it('backs up without touching the game file, then restores it', async () => {
    const fixture = await setup();
    const backup = await fixture.service.backupProfile(fixture.gameId);
    expect(await fileExists(backup.backupPath)).toBe(true);
    expect(backup.sha256).toHaveLength(64);

    const preview = await fixture.service.previewPatch(fixture.gameId, 'performance');
    const applied = await fixture.service.applyPatch((preview.plan as { id: string }).id);
    expect(applied.ok).toBe(true);
    const changed = await readText(fixture.configFile);
    expect(changed).not.toBe(GAME_INI);

    const restored = await fixture.service.restore(backup.id);
    expect(restored.ok).toBe(true);
    expect(await readText(fixture.configFile)).toBe(GAME_INI);
  });

  it('refuses while the game process is running', async () => {
    const fixture = await setup({ running: true });
    expect(await fixture.service.isGameRunning(fixture.gameId)).toBe(true);

    const preview = await fixture.service.previewPatch(fixture.gameId, 'balanced');
    expect(preview.plan).not.toBeNull();
    const result = await fixture.service.applyPatch((preview.plan as { id: string }).id);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('GAME_RUNNING');
    expect(await readText(fixture.configFile)).toBe(GAME_INI);
  });

  it('records operations in the log', async () => {
    const fixture = await setup();
    const preview = await fixture.service.previewPatch(fixture.gameId, 'balanced');
    await fixture.service.applyPatch((preview.plan as { id: string }).id);
    const logs = await fixture.service.listLogs(10);
    expect(logs.some((entry) => entry.action === 'apply' && entry.result === 'ok')).toBe(true);
    expect(logs.some((entry) => entry.action === 'preview')).toBe(true);
  });
});
