import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AgentRun,
  BackupRecord,
  ConfigPathRecord,
  GameInstallation,
  GameLearning,
  HardwareProfile,
  OperationLogEntry,
  PatchPlan,
} from '../types.js';
import { ensureDir, pathExists, writeFileAtomic } from '../security/atomic-write.js';

export interface StorePaths {
  dataDir: string;
  plansDir: string;
  backupsDir: string;
  logsFile: string;
  hardwareFile: string;
  backupsIndex: string;
  gamesFile: string;
  manualGamesFile: string;
  discoveryFile: string;
  runsDir: string;
  learningFile: string;
}

export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const localAppData = env.LOCALAPPDATA;
  if (localAppData && localAppData.trim() !== '') {
    return path.join(localAppData, 'GameTuner');
  }
  return path.join(env.USERPROFILE ?? process.cwd(), '.game-tuner');
}

export function storePathsFor(dataDir: string): StorePaths {
  return {
    dataDir,
    plansDir: path.join(dataDir, 'plans'),
    backupsDir: path.join(dataDir, 'backups'),
    logsFile: path.join(dataDir, 'logs', 'operations.jsonl'),
    hardwareFile: path.join(dataDir, 'cache', 'hardware.json'),
    backupsIndex: path.join(dataDir, 'backups', 'index.json'),
    gamesFile: path.join(dataDir, 'cache', 'games.json'),
    manualGamesFile: path.join(dataDir, 'games-manual.json'),
    discoveryFile: path.join(dataDir, 'discovery', 'paths.json'),
    runsDir: path.join(dataDir, 'discovery', 'runs'),
    learningFile: path.join(dataDir, 'learning', 'index.json'),
  };
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    const text = await fs.readFile(file, 'utf8');
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/**
 * File-backed persistence for plans, backups, logs and the hardware cache.
 *
 * Plans carry their full candidate content, so an apply can never drift from
 * what the user reviewed. Everything is written atomically.
 */
export class GameTunerStore {
  readonly paths: StorePaths;

  constructor(dataDir: string) {
    this.paths = storePathsFor(dataDir);
  }

  async init(): Promise<void> {
    await ensureDir(this.paths.dataDir);
    await ensureDir(this.paths.plansDir);
    await ensureDir(this.paths.backupsDir);
    await ensureDir(path.dirname(this.paths.logsFile));
    await ensureDir(path.dirname(this.paths.hardwareFile));
    await ensureDir(path.dirname(this.paths.discoveryFile));
    await ensureDir(this.paths.runsDir);
    await ensureDir(path.dirname(this.paths.learningFile));
  }

  async savePlan(plan: PatchPlan): Promise<void> {
    await this.init();
    await writeFileAtomic(
      path.join(this.paths.plansDir, `${plan.id}.json`),
      Buffer.from(JSON.stringify(plan, null, 2), 'utf8'),
    );
  }

  async getPlan(planId: string): Promise<PatchPlan | null> {
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(planId)) return null;
    return readJson<PatchPlan | null>(path.join(this.paths.plansDir, `${planId}.json`), null);
  }

  async listPlans(limit = 20): Promise<PatchPlan[]> {
    let files: string[] = [];
    try {
      files = await fs.readdir(this.paths.plansDir);
    } catch {
      return [];
    }
    const plans: PatchPlan[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const plan = await readJson<PatchPlan | null>(path.join(this.paths.plansDir, file), null);
      if (plan) plans.push(plan);
    }
    plans.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return plans.slice(0, limit);
  }

  async updatePlanStatus(planId: string, status: PatchPlan['status']): Promise<void> {
    const plan = await this.getPlan(planId);
    if (!plan) return;
    plan.status = status;
    await this.savePlan(plan);
  }

  async addBackup(record: BackupRecord): Promise<void> {
    const index = await this.listBackups();
    index.unshift(record);
    await writeFileAtomic(
      this.paths.backupsIndex,
      Buffer.from(JSON.stringify(index, null, 2), 'utf8'),
    );
  }

  async listBackups(): Promise<BackupRecord[]> {
    return readJson<BackupRecord[]>(this.paths.backupsIndex, []);
  }

  async getBackup(backupId: string): Promise<BackupRecord | null> {
    const all = await this.listBackups();
    return all.find((record) => record.id === backupId) ?? null;
  }

  async appendLog(entry: OperationLogEntry): Promise<void> {
    await this.init();
    await fs.appendFile(this.paths.logsFile, `${JSON.stringify(entry)}\n`, 'utf8');
  }

  async readLog(limit = 100): Promise<OperationLogEntry[]> {
    let text = '';
    try {
      text = await fs.readFile(this.paths.logsFile, 'utf8');
    } catch {
      return [];
    }
    const entries: OperationLogEntry[] = [];
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      try {
        entries.push(JSON.parse(line) as OperationLogEntry);
      } catch {
        /* skip a corrupt line rather than failing the whole log */
      }
    }
    return entries.slice(-limit).reverse();
  }

  async saveHardware(profile: HardwareProfile): Promise<void> {
    await writeFileAtomic(
      this.paths.hardwareFile,
      Buffer.from(JSON.stringify(profile, null, 2), 'utf8'),
    );
  }

  async readHardware(): Promise<HardwareProfile | null> {
    return readJson<HardwareProfile | null>(this.paths.hardwareFile, null);
  }

  async saveGames(games: unknown): Promise<void> {
    await writeFileAtomic(
      this.paths.gamesFile,
      Buffer.from(JSON.stringify(games, null, 2), 'utf8'),
    );
  }

  async readGames<T>(): Promise<T | null> {
    return readJson<T | null>(this.paths.gamesFile, null);
  }

  async readManualGames(): Promise<GameInstallation[]> {
    return readJson<GameInstallation[]>(this.paths.manualGamesFile, []);
  }

  async saveManualGames(games: GameInstallation[]): Promise<void> {
    await ensureDir(path.dirname(this.paths.manualGamesFile));
    await writeFileAtomic(
      this.paths.manualGamesFile,
      Buffer.from(JSON.stringify(games, null, 2), 'utf8'),
    );
  }

  async readDiscovery(): Promise<Record<string, ConfigPathRecord>> {
    return readJson<Record<string, ConfigPathRecord>>(this.paths.discoveryFile, {});
  }

  async saveDiscovery(records: Record<string, ConfigPathRecord>): Promise<void> {
    await ensureDir(path.dirname(this.paths.discoveryFile));
    await writeFileAtomic(
      this.paths.discoveryFile,
      Buffer.from(JSON.stringify(records, null, 2), 'utf8'),
    );
  }

  async getConfigPaths(gameId: string): Promise<ConfigPathRecord | null> {
    const all = await this.readDiscovery();
    return all[gameId] ?? null;
  }

  async setConfigPaths(gameId: string, record: ConfigPathRecord): Promise<void> {
    const all = await this.readDiscovery();
    all[gameId] = record;
    await this.saveDiscovery(all);
  }

  async saveAgentRun(run: AgentRun): Promise<void> {
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(run.id)) throw new Error('非法的 run id。');
    await ensureDir(this.paths.runsDir);
    await writeFileAtomic(
      path.join(this.paths.runsDir, `${run.id}.json`),
      Buffer.from(JSON.stringify(run, null, 2), 'utf8'),
    );
  }

  async getAgentRun(runId: string): Promise<AgentRun | null> {
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(runId)) return null;
    return readJson<AgentRun | null>(path.join(this.paths.runsDir, `${runId}.json`), null);
  }

  async readLearning(): Promise<Record<string, GameLearning>> {
    return readJson<Record<string, GameLearning>>(this.paths.learningFile, {});
  }

  async saveLearning(records: Record<string, GameLearning>): Promise<void> {
    await ensureDir(path.dirname(this.paths.learningFile));
    await writeFileAtomic(
      this.paths.learningFile,
      Buffer.from(JSON.stringify(records, null, 2), 'utf8'),
    );
  }

  async getLearning(gameId: string): Promise<GameLearning | null> {
    const all = await this.readLearning();
    return all[gameId] ?? null;
  }

  async setLearning(gameId: string, record: GameLearning): Promise<void> {
    const all = await this.readLearning();
    all[gameId] = record;
    await this.saveLearning(all);
  }

  async backupFileExists(record: BackupRecord): Promise<boolean> {
    return pathExists(record.backupPath);
  }
}
