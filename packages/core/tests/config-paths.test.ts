import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { GameInstallation } from '../src/types.js';
import {
  discoveryRootsFor,
  expandHypothesis,
  mergeCandidates,
  probeLocalCandidates,
  verifyConfigCandidate,
} from '../src/discovery/config-paths.js';
import { makeTempDir, removeAll, writeText } from './helpers.js';

afterAll(removeAll);

const INI = [
  '[/Script/Engine.GameUserSettings]',
  'sg.TextureQuality=3',
  'sg.ShadowQuality=3',
  'FrameRateLimit=0.000000',
  '',
].join('\r\n');

async function fixture(): Promise<{
  base: string;
  game: GameInstallation;
  configFile: string;
  env: NodeJS.ProcessEnv;
}> {
  const base = await makeTempDir();
  const installDir = path.join(base, 'Games', 'TestGame');
  const localAppData = path.join(base, 'LocalAppData');
  const configFile = path.join(
    localAppData,
    'TestGame',
    'Saved',
    'Config',
    'WindowsNoEditor',
    'GameUserSettings.ini',
  );
  await writeText(configFile, INI);
  await writeText(path.join(installDir, 'TestGame.uproject'), '{}');

  const game: GameInstallation = {
    id: 'steam:1',
    name: 'Test Game',
    engine: 'unreal5',
    engineVersion: '5.3',
    installDir,
    executable: path.join(installDir, 'Binaries', 'Win64', 'TestGame-Win64-Shipping.exe'),
    projectName: 'TestGame',
    appId: '1',
    configRoots: [],
    discoveredBy: ['steam'],
    evidence: [],
    verifiedConfig: false,
    warnings: [],
  };
  const env = { LOCALAPPDATA: localAppData, USERPROFILE: path.join(base, 'User') } as NodeJS.ProcessEnv;
  return { base, game, configFile, env };
}

describe('local path discovery', () => {
  it('finds the standard LOCALAPPDATA config file', async () => {
    const { game, configFile, env } = await fixture();
    const roots = discoveryRootsFor(game, env);
    const raw = await probeLocalCandidates(game, roots);
    expect(raw.map((entry) => entry.path.toLowerCase())).toContain(configFile.toLowerCase());
  });

  it('verifies and scores the real config as high confidence', async () => {
    const { game, configFile, env } = await fixture();
    const roots = discoveryRootsFor(game, env);
    const raw = (await probeLocalCandidates(game, roots)).find(
      (entry) => entry.path.toLowerCase() === configFile.toLowerCase(),
    );
    expect(raw).toBeDefined();

    const verified = await verifyConfigCandidate(raw!, game, { roots });
    expect(verified).not.toBeNull();
    expect(verified!.candidate.confidence).toBeGreaterThanOrEqual(75);
    expect(verified!.candidate.grade).toBe('high');
    expect(verified!.candidate.evidence.join(' ')).toContain('Saved/Config');
  });

  it('rejects a file outside the discovery roots', async () => {
    const { game, env } = await fixture();
    const outside = await makeTempDir();
    const file = await writeText(path.join(outside, 'GameUserSettings.ini'), INI);
    const roots = discoveryRootsFor(game, env);
    const verified = await verifyConfigCandidate(
      { path: file, root: outside, template: null, source: 'local-probe', origin: 'test' },
      game,
      { roots },
    );
    expect(verified).toBeNull();
  });

  it('rejects an unreadable encoding', async () => {
    const { game, env } = await fixture();
    const roots = discoveryRootsFor(game, env);
    const file = path.join(roots.roots[0]!, 'Saved', 'Config', 'Windows', 'bad.ini');
    const { promises: fs } = await import('node:fs');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, Buffer.from([0x81, 0x82, 0x3d, 0x31]));

    const verified = await verifyConfigCandidate(
      { path: file, root: path.dirname(file), template: null, source: 'local-probe', origin: 'test' },
      game,
      { roots },
    );
    expect(verified).toBeNull();
  });
});

describe('hypothesis expansion', () => {
  it('combines a relative template with known roots only', async () => {
    const { game, env } = await fixture();
    const roots = discoveryRootsFor(game, env);
    const expanded = expandHypothesis(
      { template: 'Saved/Config/WindowsNoEditor/GameUserSettings.ini' },
      game,
      roots,
    );
    expect(expanded.length).toBeGreaterThan(0);
    expect(
      expanded.some((entry) => entry.path.toLowerCase().endsWith('testgame\\saved\\config\\windowsnoeditor\\gameusersettings.ini')),
    ).toBe(true);
  });

  it('rejects parent-directory escapes and arbitrary absolute paths', async () => {
    const { game, env } = await fixture();
    const roots = discoveryRootsFor(game, env);
    expect(expandHypothesis({ template: '../../evil.ini' }, game, roots)).toEqual([]);
    expect(expandHypothesis({ template: '../evil.ini' }, game, roots)).toEqual([]);
    expect(expandHypothesis({ path: 'C:\\Windows\\win.ini' }, game, roots)).toEqual([]);
  });
});

describe('mergeCandidates', () => {
  it('dedupes by path and keeps the higher score', () => {
    const base = {
      path: 'C:\\Game\\a.ini',
      root: 'C:\\Game',
      template: null,
      source: 'local-probe' as const,
      grade: 'medium' as const,
      evidence: ['a'],
      verified: false,
      discoveredAt: '2026-01-01T00:00:00.000Z',
      runId: null,
      sizeBytes: 10,
      modifiedAt: null,
    };
    const merged = mergeCandidates(
      [{ ...base, confidence: 60 }],
      [{ ...base, confidence: 80, grade: 'high', evidence: ['b'] }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].confidence).toBe(80);
    expect(merged[0].grade).toBe('high');
    expect(merged[0].evidence).toEqual(['a', 'b']);
  });
});
