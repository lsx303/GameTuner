import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseVdf } from '../src/discovery/vdf.js';
import { discoverSteamGames, parseAppManifest } from '../src/discovery/steam.js';
import { identifyCandidate } from '../src/discovery/identity.js';
import { candidateConfigRoots, detectUnrealGame, inferEngineFromVersionString } from '../src/adapters/unreal/detect.js';
import { makeTempDir, removeAll, writeText } from './helpers.js';

afterAll(removeAll);

describe('parseVdf', () => {
  it('parses nested objects, quoted strings and comments', () => {
    const doc = parseVdf(`
      "libraryfolders"
      {
        "0"
        {
          "path"    "D:\\\\SteamLibrary"
          "label"   ""
        }
        // a comment
        "1"
        {
          "path" "E:\\\\Games"
        }
      }
    `);
    const folders = doc.libraryfolders as Record<string, { path?: string }>;
    expect(folders['0']?.path).toBe('D:\\SteamLibrary');
    expect(folders['1']?.path).toBe('E:\\Games');
  });

  it('throws on malformed structure', () => {
    expect(() => parseVdf('key { "a" ')).toThrow();
  });
});

async function makeSteamLibrary(): Promise<{ library: string; steamRoot: string }> {
  const base = await makeTempDir();
  const steamRoot = path.join(base, 'Steam');
  const library = path.join(base, 'Library');
  await writeText(
    path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders"\n{\n  "0"\n  {\n    "path" "${library.replace(/\\/g, '\\\\')}"\n  }\n}\n`,
  );
  return { library, steamRoot };
}

describe('steam discovery', () => {
  it('reads library folders and app manifests, and skips missing installs', async () => {
    const { library, steamRoot } = await makeSteamLibrary();
    const common = path.join(library, 'steamapps', 'common', 'TestGame');
    await writeText(path.join(common, 'TestGame.uproject'), JSON.stringify({ EngineAssociation: '5.3' }));

    await writeText(
      path.join(library, 'steamapps', 'appmanifest_12345.acf'),
      [
        '"AppState"',
        '{',
        '  "appid"    "12345"',
        '  "name"     "Test Game"',
        '  "installdir"  "TestGame"',
        '}',
      ].join('\n'),
    );
    // A manifest whose install directory does not exist must be ignored.
    await writeText(
      path.join(library, 'steamapps', 'appmanifest_99999.acf'),
      ['"AppState"', '{', '  "appid" "99999"', '  "name" "Ghost"', '  "installdir" "Ghost"', '}'].join(
        '\n',
      ),
    );

    const candidates = await discoverSteamGames({
      ProgramFiles: path.dirname(steamRoot),
      'ProgramFiles(x86)': undefined,
    } as unknown as NodeJS.ProcessEnv);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.name).toBe('Test Game');
    expect(candidates[0]?.appId).toBe('12345');
  });

  it('parses an app manifest directly', async () => {
    const base = await makeTempDir();
    const file = await writeText(
      path.join(base, 'appmanifest_1.acf'),
      '"AppState"\n{\n  "appid" "1"\n  "name" "N"\n  "installdir" "D"\n}\n',
    );
    expect(await parseAppManifest(file)).toEqual({ appId: '1', name: 'N', installDirName: 'D' });
  });
});

describe('inferEngineFromVersionString', () => {
  it('reads a UE4 build string', () => {
    expect(inferEngineFromVersionString('4.27.2-18319896+++UE4+Release-4.27')).toEqual({
      engine: 'unreal4',
      version: '4.27',
    });
  });

  it('reads a UE5 build string', () => {
    expect(inferEngineFromVersionString('5.3.2-29314046+++UE5+Release-5.3')).toEqual({
      engine: 'unreal5',
      version: '5.3',
    });
  });

  it('reads a plain version string', () => {
    expect(inferEngineFromVersionString('5.4.1')).toEqual({ engine: 'unreal5', version: '5.4' });
  });

  it('returns null for unrelated versions', () => {
    expect(inferEngineFromVersionString('1.2.3')).toBeNull();
    expect(inferEngineFromVersionString('')).toBeNull();
    expect(inferEngineFromVersionString(null)).toBeNull();
  });
});

describe('unreal detection', () => {
  async function makeUeInstall(association: string, ioStore: boolean) {
    const base = await makeTempDir();
    const install = path.join(base, 'TestGame');
    await writeText(
      path.join(install, 'TestGame.uproject'),
      JSON.stringify({ EngineAssociation: association }),
    );
    await writeText(
      path.join(install, 'Binaries', 'Win64', 'TestGame-Win64-Shipping.exe'),
      'MZ',
    );
    if (ioStore) {
      await writeText(path.join(install, 'Content', 'Paks', 'global.utoc'), 'x');
      await writeText(path.join(install, 'Content', 'Paks', 'global.ucas'), 'x');
    }
    return { base, install };
  }

  it('reads the engine version from EngineAssociation', async () => {
    const { install } = await makeUeInstall('5.3', true);
    const detection = await detectUnrealGame(install);
    expect(detection.engine).toBe('unreal5');
    expect(detection.engineVersion).toBe('5.3');
    expect(detection.project?.name).toBe('TestGame');
    expect(detection.executables[0]?.name).toBe('TestGame-Win64-Shipping.exe');
    expect(detection.warnings).toEqual([]);
  });

  it('falls back to IoStore markers when the association is a launcher GUID', async () => {
    const { install } = await makeUeInstall('A1B2C3D4', true);
    const detection = await detectUnrealGame(install);
    expect(detection.engine).toBe('unreal5');
    expect(detection.engineVersion).toBeNull();
    expect(detection.warnings.join(' ')).toContain('GUID');
  });

  it('never guesses a version from a bare .pak', async () => {
    const { install } = await makeUeInstall('', false);
    await writeText(path.join(install, 'Content', 'Paks', 'pakchunk0.pak'), 'x');
    const detection = await detectUnrealGame(install);
    expect(detection.engine).toBe('unknown');
    expect(detection.warnings.length).toBeGreaterThan(0);
  });

  it('finds config roots only when they already exist', async () => {
    const { base, install } = await makeUeInstall('5.3', true);
    const localAppData = path.join(base, 'LocalAppData');
    await writeText(
      path.join(localAppData, 'TestGame', 'Saved', 'Config', 'WindowsNoEditor', 'GameUserSettings.ini'),
      'A=1\r\n',
    );

    const roots = await candidateConfigRoots(install, 'TestGame', {
      env: { LOCALAPPDATA: localAppData } as unknown as NodeJS.ProcessEnv,
    });
    expect(roots).toHaveLength(1);
    expect(roots[0]).toContain(path.join('TestGame', 'Saved', 'Config', 'WindowsNoEditor'));

    const missing = await candidateConfigRoots(install, 'OtherGame', {
      env: { LOCALAPPDATA: localAppData } as unknown as NodeJS.ProcessEnv,
    });
    expect(missing).toEqual([]);
  });

  it('identifies an installation with evidence and a stable id', async () => {
    const { base, install } = await makeUeInstall('5.3', true);
    const localAppData = path.join(base, 'LocalAppData');
    await writeText(
      path.join(localAppData, 'TestGame', 'Saved', 'Config', 'WindowsNoEditor', 'GameUserSettings.ini'),
      'A=1\r\n',
    );

    const game = await identifyCandidate(
      {
        name: 'Test Game',
        installDir: install,
        source: 'steam',
        appId: '12345',
        evidence: ['manifest'],
      },
      { env: { LOCALAPPDATA: localAppData } as unknown as NodeJS.ProcessEnv },
    );

    expect(game.id).toBe('steam:12345');
    expect(game.engine).toBe('unreal5');
    expect(game.verifiedConfig).toBe(true);
    expect(game.configRoots).toHaveLength(1);
    expect(game.evidence.join(' ')).toContain('uproject');
  });
});
