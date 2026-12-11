import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  findWhitelistForGame,
  loadKnowledgeDirectory,
  matchKnowledgeEntry,
  validateKnowledgeEntry,
} from '../src/knowledge/knowledge.js';
import type { GameInstallation } from '../src/types.js';
import { makeTempDir, removeAll, writeText } from './helpers.js';

afterAll(removeAll);

const validEntry = {
  schemaVersion: 1,
  id: 'my-game',
  name: 'My Game',
  engine: 'unreal5',
  engineVersions: ['5.3'],
  match: { exeNames: ['MyGame-Win64-Shipping.exe'], steamAppIds: ['42'], projectNames: ['MyGame'] },
  configFiles: [{ kind: 'GameUserSettings', relativePath: 'GameUserSettings.ini' }],
  settings: [
    {
      section: '/Script/Engine.GameUserSettings',
      key: 'sg.TextureQuality',
      label: '纹理',
      kind: 'int',
      min: 0,
      max: 3,
      tiers: { low: '0', high: '2' },
      source: 'test',
    },
  ],
  verified: true,
  verifiedAt: '2026-01-01T00:00:00.000Z',
  verifiedBy: 'qa',
  evidence: 'manual verification',
  notes: '',
};

function game(overrides: Partial<GameInstallation> = {}): GameInstallation {
  return {
    id: 'steam:42',
    name: 'My Game',
    engine: 'unreal5',
    engineVersion: '5.3',
    installDir: 'C:\\Games\\MyGame',
    executable: 'C:\\Games\\MyGame\\Binaries\\Win64\\MyGame-Win64-Shipping.exe',
    projectName: 'MyGame',
    appId: '42',
    configRoots: [],
    discoveredBy: ['steam'],
    evidence: [],
    verifiedConfig: true,
    warnings: [],
    ...overrides,
  };
}

describe('validateKnowledgeEntry', () => {
  it('accepts a complete verified entry', () => {
    const result = validateKnowledgeEntry(validEntry, 'my-game.json');
    expect(result.issues).toEqual([]);
    expect(result.entry?.verified).toBe(true);
  });

  it('rejects a malformed id and a missing settings list', () => {
    const badId = validateKnowledgeEntry({ ...validEntry, id: '!' }, 'x.json');
    expect(badId.entry).toBeNull();
    expect(badId.issues[0]?.code).toBe('entry-bad-id');

    const noSettings = validateKnowledgeEntry({ ...validEntry, settings: [] }, 'x.json');
    expect(noSettings.entry).toBeNull();
    expect(noSettings.issues.some((issue) => issue.code === 'entry-no-settings')).toBe(true);
  });

  it('downgrades verification that has no evidence', () => {
    const result = validateKnowledgeEntry(
      { ...validEntry, evidence: '', verifiedBy: null, verifiedAt: null },
      'x.json',
    );
    expect(result.entry?.verified).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'entry-unsubstantiated-verification')).toBe(true);
  });

  it('rejects a config path that escapes the config root', () => {
    const result = validateKnowledgeEntry(
      { ...validEntry, configFiles: [{ kind: 'GameUserSettings', relativePath: '../../evil.ini' }] },
      'x.json',
    );
    expect(result.issues.some((issue) => issue.code === 'entry-bad-relative-path')).toBe(true);
  });
});

describe('matchKnowledgeEntry', () => {
  const entry = validateKnowledgeEntry(validEntry, 'x.json').entry!;

  it('matches by Steam AppID', () => {
    const result = matchKnowledgeEntry(entry, game());
    expect(result.matched).toBe(true);
    expect(result.versionMatched).toBe(true);
  });

  it('matches by executable name when there is no app id', () => {
    const result = matchKnowledgeEntry(entry, game({ appId: null, id: 'path:abc' }));
    expect(result.matched).toBe(true);
  });

  it('reports a version mismatch', () => {
    const result = matchKnowledgeEntry(entry, game({ engineVersion: '5.4' }));
    expect(result.matched).toBe(true);
    expect(result.versionMatched).toBe(false);
  });

  it('does not match an unrelated game', () => {
    const result = matchKnowledgeEntry(
      entry,
      game({ appId: '9', executable: 'C:\\Games\\Other\\Other.exe', projectName: 'Other', installDir: 'C:\\Games\\Other' }),
    );
    expect(result.matched).toBe(false);
  });
});

describe('findWhitelistForGame', () => {
  const entry = validateKnowledgeEntry(validEntry, 'x.json').entry!;

  it('prefers a verified entry', () => {
    const result = findWhitelistForGame([entry], game());
    expect(result.matched).toBe(true);
  });

  it('explains when nothing matches', () => {
    const result = findWhitelistForGame([], game());
    expect(result.matched).toBe(false);
    if (result.matched) return;
    expect(result.reason).toContain('只读');
  });
});

describe('loadKnowledgeDirectory', () => {
  it('loads valid files and reports broken ones', async () => {
    const dir = await makeTempDir();
    await writeText(path.join(dir, 'good.json'), JSON.stringify(validEntry));
    await writeText(path.join(dir, 'broken.json'), '{ not json');
    const result = await loadKnowledgeDirectory(dir);
    expect(result.entries).toHaveLength(1);
    expect(result.issues.some((issue) => issue.code === 'knowledge-file-invalid')).toBe(true);
  });

  it('warns instead of throwing when the directory is missing', async () => {
    const result = await loadKnowledgeDirectory(path.join(await makeTempDir(), 'nope'));
    expect(result.entries).toEqual([]);
    expect(result.issues[0]?.code).toBe('knowledge-dir-missing');
  });
});
