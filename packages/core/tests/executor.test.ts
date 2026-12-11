import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyPlan,
  newPlanId,
  planExpiry,
  restoreBackup,
  type ApprovalGateway,
  type ExecutorDependencies,
} from '../src/executor/transaction.js';
import { GameTunerStore } from '../src/store/store.js';
import { readIniFile, applyEdits, serializeIni } from '../src/ini/parser.js';
import { encodeIniText } from '../src/ini/encoding.js';
import { sha256 } from '../src/security/hash.js';
import type { PatchPlan } from '../src/types.js';
import { fileExists, makeTempDir, readText, removeAll, writeText } from './helpers.js';

const INI = [
  '[/Script/Engine.GameUserSettings]',
  'bUseVSync=False',
  'sg.TextureQuality=1',
  'sg.ShadowQuality=1',
  '',
  '; keep me',
].join('\r\n');

afterEach(removeAll);

const approve: ApprovalGateway = {
  request: async () => ({ status: 'approved', detail: 'test' }),
};
const deny: ApprovalGateway = {
  request: async () => ({ status: 'denied', detail: 'test' }),
};
const unavailable: ApprovalGateway = {
  request: async () => ({ status: 'unavailable', detail: 'test' }),
};

interface Fixture {
  root: string;
  file: string;
  store: GameTunerStore;
  deps: (overrides?: Partial<ExecutorDependencies>) => ExecutorDependencies;
}

async function setup(): Promise<Fixture> {
  const root = await makeTempDir();
  const configDir = path.join(root, 'Saved', 'Config', 'WindowsNoEditor');
  const file = await writeText(path.join(configDir, 'GameUserSettings.ini'), INI);
  const dataDir = await makeTempDir();
  const store = new GameTunerStore(dataDir);
  await store.init();

  const deps = (overrides: Partial<ExecutorDependencies> = {}): ExecutorDependencies => ({
    store,
    approval: approve,
    isGameRunning: async () => false,
    resolveAllowedRoots: async () => [configDir],
    ...overrides,
  });

  return { root, file, store, deps };
}

async function buildPlan(
  store: GameTunerStore,
  file: string,
  edits: Array<{ section: string; key: string; value: string }>,
): Promise<PatchPlan> {
  const doc = await readIniFile(file);
  const result = applyEdits(doc, edits);
  if (result.problems.length > 0) throw new Error(result.problems.join('；'));
  const candidateContent = serializeIni(result.doc);
  const originalBuffer = await fs.readFile(file);
  const candidateBuffer = encodeIniText(candidateContent, doc.encoding);
  const now = new Date();

  const plan: PatchPlan = {
    id: newPlanId(),
    createdAt: now.toISOString(),
    expiresAt: planExpiry(now),
    gameId: 'test-game',
    gameName: 'Test Game',
    engine: 'unreal5',
    preset: 'balanced',
    configFile: { path: file, kind: 'GameUserSettings' },
    originalHash: sha256(originalBuffer),
    expectedHash: sha256(candidateBuffer),
    encoding: doc.encoding,
    operations: edits.map((edit) => ({
      section: edit.section,
      key: edit.key,
      before: '1',
      after: edit.value,
      reason: 'test',
    })),
    candidateContent,
    status: 'pending',
    warnings: [],
  };
  await store.savePlan(plan);
  return plan;
}

describe('applyPlan', () => {
  it('backs up, writes, verifies and records the operation', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.TextureQuality', value: '3' },
    ]);

    const result = await applyPlan(plan.id, fixture.deps());
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const text = await readText(fixture.file);
    expect(text).toContain('sg.TextureQuality=3');
    expect(text).toContain('; keep me');
    expect(text).toContain('bUseVSync=False');

    expect(await fileExists(result.backup.backupPath)).toBe(true);
    expect(result.backup.sha256).toBe(plan.originalHash);
    expect(result.backup.gameId).toBe('test-game');

    const stored = await fixture.store.getPlan(plan.id);
    expect(stored?.status).toBe('applied');

    const logs = await fixture.store.readLog();
    expect(logs[0]?.action).toBe('apply');
    expect(logs[0]?.result).toBe('ok');
  });

  it('refuses when the user denies approval and leaves the file untouched', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '2' },
    ]);

    const result = await applyPlan(plan.id, fixture.deps({ approval: deny }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('APPROVAL_DENIED');
    expect(result.refused).toBe(true);
    expect(await readText(fixture.file)).toBe(INI);
    expect((await fixture.store.getPlan(plan.id))?.status).toBe('rejected');
  });

  it('refuses when approval is unavailable', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '2' },
    ]);

    const result = await applyPlan(plan.id, fixture.deps({ approval: unavailable }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('APPROVAL_UNAVAILABLE');
    expect(await readText(fixture.file)).toBe(INI);
  });

  it('refuses while the game is running', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '2' },
    ]);

    const result = await applyPlan(plan.id, fixture.deps({ isGameRunning: async () => true }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('GAME_RUNNING');
    expect(await readText(fixture.file)).toBe(INI);
  });

  it('refuses when the file changed after the preview', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '2' },
    ]);
    await fs.appendFile(fixture.file, 'Extra=1\r\n', 'utf8');

    const result = await applyPlan(plan.id, fixture.deps());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('HASH_MISMATCH');
  });

  it('refuses an expired plan', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '2' },
    ]);
    plan.expiresAt = new Date(Date.now() - 1000).toISOString();
    await fixture.store.savePlan(plan);

    const result = await applyPlan(plan.id, fixture.deps());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('PLAN_EXPIRED');
    expect(await readText(fixture.file)).toBe(INI);
  });

  it('refuses a tampered candidate', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '2' },
    ]);
    plan.candidateContent = plan.candidateContent.replace('sg.ShadowQuality=2', 'sg.ShadowQuality=3');
    await fixture.store.savePlan(plan);

    const result = await applyPlan(plan.id, fixture.deps());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('CANDIDATE_INVALID');
    expect(await readText(fixture.file)).toBe(INI);
  });

  it('refuses a path outside the resolved roots', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '2' },
    ]);

    const result = await applyPlan(plan.id, fixture.deps({ resolveAllowedRoots: async () => [] }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('PATH_REJECTED');
  });

  it('refuses an unknown plan id', async () => {
    const fixture = await setup();
    const result = await applyPlan('plan-does-not-exist', fixture.deps());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('PLAN_NOT_FOUND');
  });

  it('does not apply the same plan twice', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '2' },
    ]);
    expect((await applyPlan(plan.id, fixture.deps())).ok).toBe(true);
    const second = await applyPlan(plan.id, fixture.deps());
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.code).toBe('PLAN_NOT_PENDING');
  });

  it('leaves no temp files behind', async () => {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '2' },
    ]);
    await applyPlan(plan.id, fixture.deps());
    const entries = await fs.readdir(path.dirname(fixture.file));
    expect(entries.filter((entry) => entry.startsWith('.gt-tmp-'))).toEqual([]);
  });
});

describe('restoreBackup', () => {
  async function applied(): Promise<{
    fixture: Fixture;
    backupId: string;
    plan: PatchPlan;
    original: string;
  }> {
    const fixture = await setup();
    const plan = await buildPlan(fixture.store, fixture.file, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.TextureQuality', value: '3' },
      { section: '/Script/Engine.GameUserSettings', key: 'sg.ShadowQuality', value: '3' },
    ]);
    const result = await applyPlan(plan.id, fixture.deps());
    if (!result.ok) throw new Error(result.message);
    return { fixture, backupId: result.backup.id, plan, original: INI };
  }

  it('restores the original bytes', async () => {
    const { fixture, backupId, original } = await applied();
    expect(await readText(fixture.file)).not.toBe(original);

    const restored = await restoreBackup(backupId, fixture.deps());
    expect(restored.ok).toBe(true);
    expect(await readText(fixture.file)).toBe(original);
    expect(restored.rollbackBackup?.id).toBeTruthy();
  });

  it('refuses to restore while the game is running', async () => {
    const { fixture, backupId, original } = await applied();
    const restored = await restoreBackup(
      backupId,
      fixture.deps({ isGameRunning: async () => true }),
    );
    expect(restored.ok).toBe(false);
    expect(restored.code).toBe('GAME_RUNNING');
    expect(await readText(fixture.file)).not.toBe(original);
  });

  it('refuses when the backup hash no longer matches', async () => {
    const { fixture, backupId, original } = await applied();
    const record = await fixture.store.getBackup(backupId);
    await fs.writeFile(record?.backupPath as string, 'tampered', 'utf8');

    const restored = await restoreBackup(backupId, fixture.deps());
    expect(restored.ok).toBe(false);
    expect(restored.code).toBe('BACKUP_HASH_MISMATCH');
    expect(await readText(fixture.file)).not.toBe(original);
  });
});
