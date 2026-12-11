import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { BackupRecord, OperationLogEntry, PatchPlan } from '../types.js';
import { encodeIniText, decodeIniBuffer } from '../ini/encoding.js';
import { parseIniText, verifyCandidate } from '../ini/parser.js';
import { sha256, sha256File } from '../security/hash.js';
import { inspectPathSafety } from '../security/path-guard.js';
import { ensureDir, writeFileAtomic } from '../security/atomic-write.js';
import type { GameTunerStore } from '../store/store.js';

export const PLAN_TTL_MINUTES = 30;

export interface ApprovalRequest {
  planId: string;
  gameName: string;
  filePath: string;
  operationCount: number;
  summary: string;
}

export type ApprovalOutcome =
  | { status: 'approved'; detail?: string }
  | { status: 'denied'; detail?: string }
  | { status: 'unavailable'; detail?: string };

export interface ApprovalGateway {
  request(request: ApprovalRequest): Promise<ApprovalOutcome>;
}

export interface ExecutorDependencies {
  store: GameTunerStore;
  approval: ApprovalGateway;
  /** Whether the game is currently running. Refuse writes while it is. */
  isGameRunning(gameId: string): Promise<boolean>;
  /** Config directories this file is allowed to live in. */
  resolveAllowedRoots(filePath: string): Promise<string[]>;
  clock?: () => Date;
}

export type ApplyFailureCode =
  | 'PLAN_NOT_FOUND'
  | 'PLAN_NOT_PENDING'
  | 'PLAN_EXPIRED'
  | 'PLAN_EMPTY'
  | 'APPROVAL_DENIED'
  | 'APPROVAL_UNAVAILABLE'
  | 'GAME_RUNNING'
  | 'PATH_REJECTED'
  | 'HASH_MISMATCH'
  | 'CANDIDATE_INVALID'
  | 'BACKUP_FAILED'
  | 'WRITE_FAILED'
  | 'VERIFY_FAILED'
  | 'ROLLBACK_FAILED'
  | 'INTERNAL';

export interface ApplySuccess {
  ok: true;
  planId: string;
  backup: BackupRecord;
  newHash: string;
  applied: number;
  message: string;
}

export interface ApplyFailure {
  ok: false;
  code: ApplyFailureCode;
  message: string;
  /** True when the tool refused to do anything, rather than failing halfway. */
  refused: boolean;
  rollback: 'not-needed' | 'restored' | 'failed';
  backup: BackupRecord | null;
}

export type ApplyResult = ApplySuccess | ApplyFailure;

function failure(
  code: ApplyFailureCode,
  message: string,
  options: Partial<Pick<ApplyFailure, 'refused' | 'rollback' | 'backup'>> = {},
): ApplyFailure {
  return {
    ok: false,
    code,
    message,
    refused: options.refused ?? true,
    rollback: options.rollback ?? 'not-needed',
    backup: options.backup ?? null,
  };
}

async function log(
  store: GameTunerStore,
  entry: Omit<OperationLogEntry, 'id' | 'at'>,
  now: Date,
): Promise<void> {
  await store.appendLog({
    ...entry,
    id: randomUUID(),
    at: now.toISOString(),
  });
}

function assertPlanShape(plan: PatchPlan): string[] {
  const problems: string[] = [];
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(plan.id)) problems.push('计划 id 非法。');
  if (!plan.configFile || typeof plan.configFile.path !== 'string') problems.push('计划缺少配置文件路径。');
  if (!Array.isArray(plan.operations) || plan.operations.length === 0) problems.push('计划没有任何修改操作。');
  if (typeof plan.originalHash !== 'string' || plan.originalHash.length !== 64) {
    problems.push('计划缺少原始文件哈希。');
  }
  if (typeof plan.expectedHash !== 'string' || plan.expectedHash.length !== 64) {
    problems.push('计划缺少候选文件哈希。');
  }
  if (typeof plan.candidateContent !== 'string') problems.push('计划缺少候选文件内容。');
  return problems;
}

/**
 * Apply a saved plan.
 *
 * The plan id is the only input: the path, values and hashes all come from the
 * stored plan, which was created from an approved preview. Every step re-checks
 * its own preconditions, and any deviation aborts before or after the write.
 */
export async function applyPlan(
  planId: string,
  deps: ExecutorDependencies,
): Promise<ApplyResult> {
  const now = (deps.clock ?? (() => new Date()))();
  const store = deps.store;

  const plan = await store.getPlan(planId);
  if (!plan) {
    return failure('PLAN_NOT_FOUND', `找不到计划 ${planId}，请重新生成预览。`);
  }

  const shapeProblems = assertPlanShape(plan);
  if (shapeProblems.length > 0) {
    await log(store, {
      action: 'refuse',
      gameId: plan.gameId,
      planId,
      result: 'refused',
      message: `计划结构不完整：${shapeProblems.join('；')}`,
      backupPath: null,
      details: {},
    }, now);
    return failure('CANDIDATE_INVALID', `计划结构不完整：${shapeProblems.join('；')}`);
  }

  if (plan.status !== 'pending') {
    return failure('PLAN_NOT_PENDING', `计划状态为 ${plan.status}，不能重复应用。`);
  }

  if (new Date(plan.expiresAt).getTime() <= now.getTime()) {
    await store.updatePlanStatus(planId, 'expired');
    await log(store, {
      action: 'refuse',
      gameId: plan.gameId,
      planId,
      result: 'refused',
      message: '计划已过期。',
      backupPath: null,
      details: { expiresAt: plan.expiresAt },
    }, now);
    return failure('PLAN_EXPIRED', '计划已过期，请重新生成预览。');
  }

  if (plan.operations.length === 0) {
    return failure('PLAN_EMPTY', '计划没有任何修改，无需应用。');
  }

  const approval = await deps.approval.request({
    planId,
    gameName: plan.gameName,
    filePath: plan.configFile.path,
    operationCount: plan.operations.length,
    summary: plan.operations.map((operation) => `${operation.key}: ${operation.before} → ${operation.after}`).join('；'),
  });

  if (approval.status !== 'approved') {
    const code = approval.status === 'denied' ? 'APPROVAL_DENIED' : 'APPROVAL_UNAVAILABLE';
    const message =
      approval.status === 'denied'
        ? '用户拒绝了本次配置修改。'
        : '审批服务不可用，无法获得用户确认，已拒绝写入。';
    await store.updatePlanStatus(planId, 'rejected');
    await log(store, {
      action: 'refuse',
      gameId: plan.gameId,
      planId,
      result: 'refused',
      message,
      backupPath: null,
      details: { approval: approval.status, detail: approval.detail ?? null },
    }, now);
    return failure(code, message);
  }

  if (await deps.isGameRunning(plan.gameId)) {
    await log(store, {
      action: 'refuse',
      gameId: plan.gameId,
      planId,
      result: 'refused',
      message: '游戏正在运行，已拒绝修改配置。',
      backupPath: null,
      details: {},
    }, now);
    return failure('GAME_RUNNING', '检测到游戏正在运行。请先完全退出游戏后再应用修改。');
  }

  const roots = await deps.resolveAllowedRoots(plan.configFile.path);
  if (roots.length === 0) {
    return failure('PATH_REJECTED', '无法确认该文件所属的配置根目录，已拒绝写入。');
  }
  const safety = await inspectPathSafety(plan.configFile.path, roots);
  if (!safety.ok) {
    const message = safety.issues.map((issue) => issue.message).join('；');
    await log(store, {
      action: 'refuse',
      gameId: plan.gameId,
      planId,
      result: 'refused',
      message,
      backupPath: null,
      details: { issues: safety.issues },
    }, now);
    return failure('PATH_REJECTED', `路径安全检查未通过：${message}`);
  }

  let originalBuffer: Buffer;
  try {
    originalBuffer = await fs.readFile(plan.configFile.path);
  } catch (error) {
    return failure('HASH_MISMATCH', `无法读取配置文件：${(error as Error).message}`);
  }

  const currentHash = sha256(originalBuffer);
  if (currentHash !== plan.originalHash) {
    await log(store, {
      action: 'refuse',
      gameId: plan.gameId,
      planId,
      result: 'refused',
      message: '文件在预览之后发生了变化。',
      backupPath: null,
      details: { expected: plan.originalHash, actual: currentHash },
    }, now);
    return failure(
      'HASH_MISMATCH',
      '配置文件在预览之后已发生变化（可能被游戏或其他工具改写）。请重新生成预览。',
    );
  }

  let candidateBuffer: Buffer;
  try {
    candidateBuffer = encodeIniText(plan.candidateContent, plan.encoding);
  } catch (error) {
    return failure('CANDIDATE_INVALID', `无法按原编码生成候选内容：${(error as Error).message}`);
  }

  const candidateHash = sha256(candidateBuffer);
  if (candidateHash !== plan.expectedHash) {
    await log(store, {
      action: 'refuse',
      gameId: plan.gameId,
      planId,
      result: 'refused',
      message: '候选内容与预览时的哈希不一致。',
      backupPath: null,
      details: { expected: plan.expectedHash, actual: candidateHash },
    }, now);
    return failure('CANDIDATE_INVALID', '候选内容已损坏，与预览时不一致。请重新生成预览。');
  }

  // Re-verify the candidate parses and contains every planned value.
  const candidateDoc = parseIniText(plan.candidateContent, plan.configFile.path);
  const originalDoc = parseIniText(decodeIniBuffer(originalBuffer).text, plan.configFile.path);
  const expectedValues = plan.operations.map((operation) => ({
    section: operation.section,
    key: operation.key,
    value: operation.after,
  }));
  const verifyProblems = verifyCandidate(originalDoc, candidateDoc, expectedValues);
  const editedSections = new Set(expectedValues.map((edit) => edit.section.toLowerCase()));
  const relevantDuplicates = candidateDoc.duplicateKeys.filter((entry) =>
    editedSections.has((entry.split('::')[0] ?? '').toLowerCase()),
  );
  if (relevantDuplicates.length > 0) {
    verifyProblems.push(`候选配置在被修改的 section 中存在重复键。`);
  }
  if (verifyProblems.length > 0) {
    return failure('CANDIDATE_INVALID', `候选配置校验失败：${verifyProblems.join('；')}`);
  }

  // Backup first, and prove the backup matches the original bytes.
  let backup: BackupRecord;
  try {
    backup = await createBackup({
      store,
      plan,
      filePath: plan.configFile.path,
      buffer: originalBuffer,
      now,
    });
  } catch (error) {
    await log(store, {
      action: 'refuse',
      gameId: plan.gameId,
      planId,
      result: 'refused',
      message: `备份失败：${(error as Error).message}`,
      backupPath: null,
      details: {},
    }, now);
    return failure('BACKUP_FAILED', `创建备份失败，已拒绝写入：${(error as Error).message}`);
  }

  try {
    await writeFileAtomic(plan.configFile.path, candidateBuffer);
  } catch (error) {
    const rollback = await tryRestore(plan.configFile.path, originalBuffer);
    await log(store, {
      action: 'apply',
      gameId: plan.gameId,
      planId,
      result: 'failed',
      message: `写入失败：${(error as Error).message}`,
      backupPath: backup.backupPath,
      details: { rollback },
    }, now);
    return failure('WRITE_FAILED', `写入配置文件失败：${(error as Error).message}`, {
      refused: false,
      rollback,
      backup,
    });
  }

  try {
    const afterBuffer = await fs.readFile(plan.configFile.path);
    const afterHash = sha256(afterBuffer);
    if (afterHash !== plan.expectedHash) {
      throw new Error(`写入后的文件哈希与预期不符（${afterHash}）。`);
    }
    const decoded = decodeIniBuffer(afterBuffer);
    const afterDoc = parseIniText(decoded.text, plan.configFile.path);
    const afterDuplicates = afterDoc.duplicateKeys.filter((entry) =>
      editedSections.has((entry.split('::')[0] ?? '').toLowerCase()),
    );
    if (afterDuplicates.length > 0) throw new Error('写入后的配置文件在被修改的 section 中存在重复键。');
    const afterProblems = verifyCandidate(candidateDoc, afterDoc, expectedValues);
    if (afterProblems.length > 0) throw new Error(afterProblems.join('；'));
  } catch (error) {
    const rollback = await tryRestore(plan.configFile.path, originalBuffer);
    await store.updatePlanStatus(planId, 'pending');
    await log(store, {
      action: 'apply',
      gameId: plan.gameId,
      planId,
      result: 'failed',
      message: `写入后校验失败：${(error as Error).message}`,
      backupPath: backup.backupPath,
      details: { rollback },
    }, now);
    return failure(
      rollback === 'restored' ? 'VERIFY_FAILED' : 'ROLLBACK_FAILED',
      rollback === 'restored'
        ? `写入后校验失败，已从备份恢复原文件：${(error as Error).message}`
        : `写入后校验失败，且自动恢复失败。请使用备份 ${backup.backupPath} 手动恢复：${(error as Error).message}`,
      { refused: false, rollback, backup },
    );
  }

  await store.updatePlanStatus(planId, 'applied');
  await log(store, {
    action: 'apply',
    gameId: plan.gameId,
    planId,
    result: 'ok',
    message: `已应用 ${plan.operations.length} 项修改。`,
    backupPath: backup.backupPath,
    details: {
      newHash: plan.expectedHash,
      operations: plan.operations.map((operation) => `${operation.key}: ${operation.before} → ${operation.after}`),
    },
  }, now);

  return {
    ok: true,
    planId,
    backup,
    newHash: plan.expectedHash,
    applied: plan.operations.length,
    message: `已应用 ${plan.operations.length} 项修改，并已校验写入结果。`,
  };
}

async function createBackup(options: {
  store: GameTunerStore;
  plan: PatchPlan | null;
  filePath: string;
  buffer: Buffer;
  now: Date;
  gameId?: string | null;
}): Promise<BackupRecord> {  const { store, plan, filePath, buffer, now } = options;
  const id = randomUUID();
  await ensureDir(store.paths.backupsDir);
  const safeName = path.basename(filePath).replace(/[^a-zA-Z0-9._-]/g, '_');
  const backupPath = path.join(store.paths.backupsDir, `${now.toISOString().replace(/[:.]/g, '-')}-${safeName}-${id.slice(0, 8)}.bak`);

  await fs.writeFile(backupPath, buffer, { flag: 'wx' });
  const backupHash = await sha256File(backupPath);
  const expectedHash = sha256(buffer);
  if (backupHash !== expectedHash) {
    await fs.unlink(backupPath).catch(() => undefined);
    throw new Error('备份文件的哈希与原文件不一致。');
  }

  const record: BackupRecord = {
    id,
    planId: plan?.id ?? null,
    gameId: plan?.gameId ?? options.gameId ?? null,
    filePath,
    backupPath,
    sha256: expectedHash,
    sizeBytes: buffer.byteLength,
    createdAt: now.toISOString(),
  };
  await store.addBackup(record);
  return record;
}

async function tryRestore(
  filePath: string,
  originalBuffer: Buffer,
): Promise<'not-needed' | 'restored' | 'failed'> {
  try {
    await writeFileAtomic(filePath, originalBuffer);
    const hash = await sha256File(filePath);
    return hash === sha256(originalBuffer) ? 'restored' : 'failed';
  } catch {
    return 'failed';
  }
}

export interface RestoreResult {
  ok: boolean;
  code?: ApplyFailureCode | 'BACKUP_NOT_FOUND' | 'BACKUP_HASH_MISMATCH';
  message: string;
  rollbackBackup: BackupRecord | null;
}

/**
 * Restore a backup file over its original path.
 *
 * Restoring is also a write, so it needs the same approval, the same path
 * checks and the same game-not-running guard. The pre-restore state is backed
 * up first, so a restore can be undone.
 */
export async function restoreBackup(
  backupId: string,
  deps: ExecutorDependencies,
): Promise<RestoreResult> {
  const now = (deps.clock ?? (() => new Date()))();
  const store = deps.store;
  const record = await store.getBackup(backupId);
  if (!record) {
    return { ok: false, code: 'BACKUP_NOT_FOUND', message: `找不到备份 ${backupId}。`, rollbackBackup: null };
  }

  const approval = await deps.approval.request({
    planId: `restore:${record.id}`,
    gameName: record.gameId ?? '未知游戏',
    filePath: record.filePath,
    operationCount: 1,
    summary: `从备份 ${path.basename(record.backupPath)} 恢复配置文件`,
  });
  if (approval.status !== 'approved') {
    const message =
      approval.status === 'denied' ? '用户拒绝了恢复操作。' : '审批服务不可用，已拒绝恢复。';
    return {
      ok: false,
      code: approval.status === 'denied' ? 'APPROVAL_DENIED' : 'APPROVAL_UNAVAILABLE',
      message,
      rollbackBackup: null,
    };
  }

  if (record.gameId && (await deps.isGameRunning(record.gameId))) {
    return { ok: false, code: 'GAME_RUNNING', message: '游戏正在运行，已拒绝恢复配置。', rollbackBackup: null };
  }

  const roots = await deps.resolveAllowedRoots(record.filePath);
  const safety = await inspectPathSafety(record.filePath, roots);
  if (!safety.ok) {
    return {
      ok: false,
      code: 'PATH_REJECTED',
      message: `路径安全检查未通过：${safety.issues.map((issue) => issue.message).join('；')}`,
      rollbackBackup: null,
    };
  }

  let backupBuffer: Buffer;
  try {
    backupBuffer = await fs.readFile(record.backupPath);
  } catch (error) {
    return {
      ok: false,
      code: 'BACKUP_NOT_FOUND',
      message: `无法读取备份文件：${(error as Error).message}`,
      rollbackBackup: null,
    };
  }

  if (sha256(backupBuffer) !== record.sha256) {
    return {
      ok: false,
      code: 'BACKUP_HASH_MISMATCH',
      message: '备份文件的哈希与记录不一致，可能已被修改，已拒绝恢复。',
      rollbackBackup: null,
    };
  }

  let preRestore: BackupRecord | null = null;
  try {
    const current = await fs.readFile(record.filePath);
    preRestore = await createBackup({
      store,
      plan: null,
      filePath: record.filePath,
      buffer: current,
      now,
    });
  } catch (error) {
    return {
      ok: false,
      code: 'BACKUP_FAILED',
      message: `无法为恢复前的当前状态创建备份：${(error as Error).message}`,
      rollbackBackup: null,
    };
  }

  try {
    await writeFileAtomic(record.filePath, backupBuffer);
    const hash = await sha256File(record.filePath);
    if (hash !== record.sha256) {
      throw new Error('恢复后的文件哈希与备份不一致。');
    }
  } catch (error) {
    return {
      ok: false,
      code: 'VERIFY_FAILED',
      message: `恢复失败：${(error as Error).message}`,
      rollbackBackup: preRestore,
    };
  }

  await log(store, {
    action: 'restore',
    gameId: record.gameId,
    planId: record.planId,
    result: 'ok',
    message: `已从备份恢复 ${record.filePath}。`,
    backupPath: record.backupPath,
    details: { restoredHash: record.sha256 },
  }, now);

  return {
    ok: true,
    message: `已从备份恢复 ${record.filePath}，恢复前的状态也已备份。`,
    rollbackBackup: preRestore,
  };
}

/** Persist a plan and return the value that is stored. */
export async function savePlan(store: GameTunerStore, plan: PatchPlan): Promise<PatchPlan> {
  await store.savePlan(plan);
  return plan;
}

export function newPlanId(): string {
  return `plan-${randomUUID()}`;
}

/** Copy a game config into the backup store without modifying anything. */
export async function createManualBackup(
  store: GameTunerStore,
  filePath: string,
  gameId: string | null,
  now = new Date(),
): Promise<BackupRecord> {
  const buffer = await fs.readFile(filePath);
  return createBackup({ store, plan: null, filePath, buffer, now, gameId });
}

export function planExpiry(from: Date, ttlMinutes = PLAN_TTL_MINUTES): string {
  return new Date(from.getTime() + ttlMinutes * 60_000).toISOString();
}
