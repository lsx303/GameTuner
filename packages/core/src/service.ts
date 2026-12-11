import path from 'node:path';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type {
  BackupRecord,
  ConfigFile,
  ConfigPathCandidate,
  ConfigPathRecord,
  DiscoveryResult,
  GameAnalysis,
  GameInstallation,
  GameLearning,
  GamePatch,
  GameSettings,
  HardwareProfile,
  LearnedKey,
  LearningDiff,
  OperationLogEntry,
  PatchOperation,
  PatchPlan,
  PresetId,
  Recommendation,
  RunningGame,
  SettingDefinition,
  AgentRun,
  TrialChange,
  TrialRecord,
} from './types.js';
import { GameTunerStore, defaultDataDir } from './store/store.js';
import { probeHardware } from './hardware/probe.js';
import type { CommandRunner } from './system/command.js';
import { defaultCommandRunner } from './system/command.js';
import { discoverSteamGames } from './discovery/steam.js';
import { discoverEpicGames } from './discovery/epic.js';
import { identifyCandidates } from './discovery/identity.js';
import { listRunningProcesses, matchRunningProcesses } from './discovery/processes.js';
import type { InstallCandidate } from './discovery/candidates.js';
import { UnrealAdapter } from './adapters/unreal/adapter.js';
import { GENERIC_UE_SETTINGS } from './adapters/unreal/settings-catalog.js';
import {
  findWhitelistForGame,
  loadKnowledgeDirectory,
  type GameKnowledgeEntry,
} from './knowledge/knowledge.js';
import { analyzeGame } from './recommendation/analyze.js';
import { buildOperations, presetLabel } from './recommendation/presets.js';
import { scoreHardware } from './recommendation/score.js';
import { applyEdits, getValue, serializeIni } from './ini/parser.js';
import { sha256 } from './security/hash.js';
import { isPathInsideAny } from './security/path-guard.js';
import { encodeIniText } from './ini/encoding.js';
import {
  discoveryRootsFor,
  expandHypothesis,
  mergeCandidates,
  probeLocalCandidates,
  verifyConfigCandidate,
} from './discovery/config-paths.js';
import type { ChatProvider, WebPort } from './agent/types.js';
import { runConfigDiscoveryAgent } from './agent/loop.js';
import { createProviderFromEnv } from './agent/openai-provider.js';
import {
  buildTrialChanges,
  categorizeKey,
  diffSnapshots,
  emptyLearning,
  evaluateTrial,
  learnFromChanges,
  learnedKeyId,
  readConfigValues,
  readLearningSnapshot,
} from './learning/learning.js';
import {
  applyPlan,
  createManualBackup,
  newPlanId,
  planExpiry,
  restoreBackup,
  type ApplyResult,
  type ApprovalGateway,
  type ExecutorDependencies,
  type RestoreResult,
} from './executor/transaction.js';

export class GameTunerError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'GameTunerError';
    this.code = code;
  }
}

export interface GameTunerOptions {
  dataDir?: string;
  knowledgeDir?: string;
  runner?: CommandRunner;
  env?: NodeJS.ProcessEnv;
  /** Approval gateway used by writes. Defaults to "unavailable" (fail closed). */
  approval?: ApprovalGateway;
  clock?: () => Date;
  /** Model provider for the discovery agent; defaults to environment config. */
  provider?: ChatProvider | null;
  /** Search/fetch port for the discovery agent; defaults to none (local only). */
  web?: WebPort | null;
}

export interface ScanResult {
  games: GameInstallation[];
  scannedAt: string;
  sources: string[];
  warnings: string[];
}

export interface RunningResult {
  running: RunningGame[];
  games: Array<{ gameId: string; pid: number; name: string }>;
}

export interface ProfileView {
  game: GameInstallation;
  configFile: ConfigFile | null;
  settings: GameSettings | null;
  supported: SettingDefinition[];
  values: Record<string, string>;
  whitelistStatus: {
    matched: boolean;
    verified: boolean;
    versionMatched: boolean;
    gameName: string | null;
    reason: string;
  };
  warnings: string[];
}

export interface PreviewResult {
  game: GameInstallation;
  preset: PresetId;
  configFile: ConfigFile | null;
  writeAllowed: boolean;
  refusal: string | null;
  operations: PatchOperation[];
  skipped: Array<{ setting: string; reason: string }>;
  warnings: string[];
  plan: PatchPlan | null;
  analysis: GameAnalysis;
}

export interface DashboardSnapshot {
  hardware: HardwareProfile | null;
  score: ReturnType<typeof scoreHardware> | null;
  games: GameInstallation[];
  running: RunningGame[];
  recentLogs: OperationLogEntry[];
  backups: BackupRecord[];
  knowledge: { entries: number; verified: number; issues: number };
  dataDir: string;
  generatedAt: string;
}

const GAME_RUNNING_CACHE_MS = 1500;

function isInside(child: string, parent: string): boolean {
  const normalize = (value: string) => path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
  const childKey = normalize(child);
  const parentKey = normalize(parent);
  return childKey === parentKey || childKey.startsWith(`${parentKey}${path.sep}`);
}

/**
 * Application service shared by the DSH tools, the HTTP API and the CLI.
 *
 * Read paths are cheap and safe; every write goes through the executor, which
 * needs explicit approval and re-validates the plan.
 */
export class GameTunerService {
  readonly store: GameTunerStore;
  readonly dataDir: string;

  private readonly knowledgeDir: string;
  private readonly runner: CommandRunner;
  private readonly env: NodeJS.ProcessEnv;
  private readonly clock: () => Date;
  private readonly approval: ApprovalGateway;
  private readonly provider: ChatProvider | null;
  private readonly web: WebPort | null;

  private knowledge: GameKnowledgeEntry[] = [];
  private knowledgeIssues = 0;
  private installations: GameInstallation[] = [];
  private manualGames: GameInstallation[] = [];
  private hardware: HardwareProfile | null = null;
  private runningCache: { at: number; value: RunningGame[] } | null = null;
  private initialized = false;
  private lastScanAt: string | null = null;
  private adapter: UnrealAdapter;

  constructor(options: GameTunerOptions = {}) {
    this.dataDir = options.dataDir ?? defaultDataDir(options.env ?? process.env);
    this.knowledgeDir = options.knowledgeDir ?? path.join(this.dataDir, 'knowledge');
    this.store = new GameTunerStore(this.dataDir);
    this.runner = options.runner ?? defaultCommandRunner;
    this.env = options.env ?? process.env;
    this.clock = options.clock ?? (() => new Date());
    this.approval = options.approval ?? {
      request: async () => ({
        status: 'unavailable',
        detail: '当前未接入审批服务，写入被拒绝。',
      }),
    };
    this.provider =
      options.provider === undefined ? createProviderFromEnv(this.env) : options.provider;
    this.web = options.web ?? null;
    this.adapter = new UnrealAdapter({ knowledge: [] });
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.store.init();
    const knowledge = await loadKnowledgeDirectory(this.knowledgeDir);
    this.knowledge = knowledge.entries;
    this.knowledgeIssues = knowledge.issues.filter((issue) => issue.severity === 'error').length;
    this.adapter = new UnrealAdapter({ knowledge: this.knowledge });

    this.manualGames = await this.store.readManualGames();
    const cachedGames = await this.store.readGames<ScanResult>();
    if (cachedGames?.games) {
      this.installations = this.mergeGames(this.manualGames, cachedGames.games);
      this.lastScanAt = cachedGames.scannedAt ?? null;
    } else if (this.manualGames.length > 0) {
      this.installations = this.mergeGames(this.manualGames, []);
    }
    this.hardware = await this.store.readHardware();
    this.initialized = true;
  }

  get knowledgeEntries(): GameKnowledgeEntry[] {
    return this.knowledge;
  }

  get lastScan(): string | null {
    return this.lastScanAt;
  }

  /* ---------------------------------------------------------------- */
  /* Hardware                                                          */
  /* ---------------------------------------------------------------- */

  async refreshHardware(): Promise<HardwareProfile> {
    await this.init();
    const profile = await probeHardware({ runner: this.runner, now: this.clock });
    this.hardware = profile;
    try {
      await this.store.saveHardware(profile);
    } catch {
      // A cache write failure must not break the read path.
    }
    return profile;
  }

  async getHardware(options: { refresh?: boolean } = {}): Promise<HardwareProfile | null> {
    await this.init();
    if (options.refresh || !this.hardware) return this.refreshHardware();
    return this.hardware;
  }

  /* ---------------------------------------------------------------- */
  /* Discovery                                                         */
  /* ---------------------------------------------------------------- */

  async scanInstalledGames(options: { refresh?: boolean } = {}): Promise<ScanResult> {
    await this.init();
    if (!options.refresh && this.installations.length > 0) {
      return {
        games: this.installations,
        scannedAt: this.lastScanAt ?? this.clock().toISOString(),
        sources: this.sourcesOf(this.installations),
        warnings: [],
      };
    }

    const warnings: string[] = [];
    const candidates: InstallCandidate[] = [];

    try {
      candidates.push(...(await discoverSteamGames(this.env)));
    } catch (error) {
      warnings.push(`Steam 扫描失败：${(error as Error).message}`);
    }
    try {
      candidates.push(...(await discoverEpicGames(this.env)));
    } catch (error) {
      warnings.push(`Epic 扫描失败：${(error as Error).message}`);
    }

    if (candidates.length === 0) {
      warnings.push(
        '未发现任何通过 Steam/Epic 安装的候选游戏。可通过 game_scan_installed 的 extraDirs 参数指定安装目录。',
      );
    }

    const games = await identifyCandidates(candidates, { env: this.env, runner: this.runner });
    this.installations = this.mergeGames(this.manualGames, games);
    this.lastScanAt = this.clock().toISOString();
    const result: ScanResult = {
      games: this.installations,
      scannedAt: this.lastScanAt,
      sources: this.sourcesOf(this.installations),
      warnings,
    };
    try {
      await this.store.saveGames(result);
    } catch {
      // Ignore cache write failures.
    }
    return result;
  }

  private sourcesOf(games: GameInstallation[]): string[] {
    const sources = new Set<string>();
    for (const game of games) for (const source of game.discoveredBy) sources.add(source);
    return [...sources];
  }

  async listGames(): Promise<GameInstallation[]> {
    await this.init();
    if (this.installations.length === 0) {
      await this.scanInstalledGames();
    } else if (this.manualGames.length > 0) {
      this.installations = this.mergeGames(this.manualGames, this.installations);
    }
    return this.installations;
  }

  private mergeGames(
    primary: GameInstallation[],
    secondary: GameInstallation[],
  ): GameInstallation[] {
    const byId = new Map<string, GameInstallation>();
    for (const game of [...secondary, ...primary]) byId.set(game.id, game);
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Add a game that no launcher manifest knows about.
   *
   * Identity still comes from local evidence (`.uproject`, executables,
   * config directories); the launcher is simply replaced by the user's
   * explicit choice of install directory.
   */
  async addManualGame(input: {
    name?: string;
    installDir: string;
    executable?: string;
    configDir?: string;
  }): Promise<GameInstallation> {
    await this.init();
    const installDir = path.resolve((input.installDir ?? '').trim());
    if (installDir === '') {
      throw new GameTunerError('BAD_INPUT', '缺少安装目录。');
    }
    const dirStat = await fs.stat(installDir).catch(() => null);
    if (!dirStat?.isDirectory()) {
      throw new GameTunerError('INSTALL_DIR_NOT_FOUND', `安装目录不存在：${installDir}`);
    }

    let executable: string | null = null;
    if (input.executable && input.executable.trim() !== '') {
      executable = path.resolve(input.executable.trim());
      const exeStat = await fs.stat(executable).catch(() => null);
      if (!exeStat?.isFile() || !/\.exe$/i.test(executable)) {
        throw new GameTunerError('EXECUTABLE_NOT_FOUND', `可执行文件不存在：${executable}`);
      }
      const relative = path.relative(installDir, executable);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new GameTunerError('EXECUTABLE_OUTSIDE', '可执行文件必须位于安装目录内。');
      }
    }

    let configDir: string | null = null;
    if (input.configDir && input.configDir.trim() !== '') {
      configDir = path.resolve(input.configDir.trim());
      const configStat = await fs.stat(configDir).catch(() => null);
      if (!configStat?.isDirectory()) {
        throw new GameTunerError('CONFIG_DIR_NOT_FOUND', `配置目录不存在：${configDir}`);
      }
    }

    const candidate: InstallCandidate = {
      name: (input.name ?? '').trim() || path.basename(installDir),
      installDir,
      source: 'manual',
      appId: null,
      evidence: ['手动添加：用户指定安装目录'],
    };
    const [game] = await identifyCandidates([candidate], {
      env: this.env,
      runner: this.runner,
    });
    if (!game) throw new GameTunerError('IDENTIFY_FAILED', '无法识别该安装目录。');

    if (input.name && input.name.trim() !== '') game.name = input.name.trim();
    if (executable) {
      game.executable = executable;
      game.evidence.push('手动指定可执行文件');
    }
    if (configDir) {
      game.configRoots = [configDir];
      game.verifiedConfig = true;
      game.evidence.push('手动指定配置目录');
    }
    game.warnings = [
      ...game.warnings.filter((warning) => !warning.includes('按可执行文件名')),
      '手动添加：没有启动器清单校验，识别依据为本机目录结构。',
    ];

    this.manualGames = [
      ...this.manualGames.filter(
        (entry) =>
          entry.id !== game.id &&
          path.resolve(entry.installDir).toLowerCase() !== installDir.toLowerCase(),
      ),
      game,
    ];
    await this.store.saveManualGames(this.manualGames);
    this.installations = this.mergeGames(this.manualGames, this.installations);

    await this.log({
      action: 'read',
      gameId: game.id,
      planId: null,
      result: 'ok',
      message: `手动添加游戏：${game.name}`,
      backupPath: null,
      details: { installDir, configDir },
    });

    return game;
  }

  async removeManualGame(gameId: string): Promise<boolean> {
    await this.init();
    if (!this.manualGames.some((game) => game.id === gameId)) {
      throw new GameTunerError('NOT_MANUAL_GAME', '该游戏不是手动添加的，无法移除。');
    }
    this.manualGames = this.manualGames.filter((game) => game.id !== gameId);
    await this.store.saveManualGames(this.manualGames);
    this.installations = this.installations.filter((game) => game.id !== gameId);
    return true;
  }

  async getGame(gameId: string): Promise<GameInstallation> {
    const games = await this.listGames();
    const game = games.find((entry) => entry.id === gameId);
    if (!game) throw new GameTunerError('GAME_NOT_FOUND', `找不到游戏 ${gameId}，请先扫描。`);
    return game;
  }

  async listRunning(): Promise<RunningResult> {
    await this.init();
    const games = await this.listGames();
    let processes;
    try {
      processes = await listRunningProcesses(this.runner);
    } catch (error) {
      throw new GameTunerError('PROCESS_SCAN_FAILED', `读取进程列表失败：${(error as Error).message}`);
    }
    const running = matchRunningProcesses(processes, games);
    const matched = running.filter((entry) => entry.gameId !== null);
    this.runningCache = { at: Date.now(), value: matched };
    return {
      running,
      games: matched.map((entry) => ({
        gameId: entry.gameId as string,
        pid: entry.pid,
        name: entry.name,
      })),
    };
  }

  async isGameRunning(gameId: string): Promise<boolean> {
    const cached = this.runningCache;
    if (cached && Date.now() - cached.at < GAME_RUNNING_CACHE_MS) {
      return cached.value.some((entry) => entry.gameId === gameId);
    }
    try {
      const result = await this.listRunning();
      return result.games.some((entry) => entry.gameId === gameId);
    } catch {
      // If the process list cannot be read, treat the game as running: fail closed.
      return true;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Reading                                                           */
  /* ---------------------------------------------------------------- */

  private whitelistStatus(game: GameInstallation): ProfileView['whitelistStatus'] {
    const match = findWhitelistForGame(this.knowledge, game);
    if (!match.matched) {
      return {
        matched: false,
        verified: false,
        versionMatched: false,
        gameName: null,
        reason: '未适配白名单；学习模式下可修改游戏自己写入过的键。',
      };
    }
    const whitelist = match.whitelist;
    const reasons: string[] = [];
    if (!whitelist.verified) reasons.push('白名单尚未在真实安装上验证');
    if (!match.versionMatched) reasons.push('引擎版本不在已验证范围内');
    return {
      matched: true,
      verified: whitelist.verified,
      versionMatched: match.versionMatched,
      gameName: whitelist.gameName,
      reason: reasons.length === 0 ? '白名单已验证，可生成可写入的修改计划。' : `${reasons.join('；')}（学习模式仍可试运行）`,
    };
  }

  async getSupportedSettings(gameId: string): Promise<{
    settings: SettingDefinition[];
    whitelistStatus: ProfileView['whitelistStatus'];
  }> {
    const game = await this.getGame(gameId);
    const context = { game, knowledge: [] };
    const settings = await this.adapter.getSupportedSettings(context);
    return { settings, whitelistStatus: this.whitelistStatus(game) };
  }

  async readProfile(gameId: string): Promise<ProfileView> {
    const game = await this.getGame(gameId);
    const context = { game: await this.gameWithDiscoveredRoots(game), knowledge: [] };
    const configFiles = await this.adapter.locateConfig(context);
    const configFile = configFiles[0] ?? null;
    const supported = await this.adapter.getSupportedSettings(context);
    const warnings = game.warnings.filter((warning) => {
      if (!configFile) return true;
      // These two are identity limitations, not write blockers, once the
      // config path is confirmed and learning mode can authorize keys.
      return !warning.includes('未找到 .uproject') && !warning.includes('按可执行文件名');
    });
    if (configFile && game.engine === 'unknown') {
      warnings.push('引擎版本未确认（学习模式不需要引擎版本）。');
    }

    let settings: GameSettings | null = null;
    if (configFile) {
      try {
        settings = await this.adapter.readConfig(configFile);
        if (settings.document.problems.length > 0) {
          warnings.push(...settings.document.problems);
        }
        if (settings.document.duplicateKeys.length > 0) {
          warnings.push(`检测到重复键：${settings.document.duplicateKeys.join('；')}`);
        }
      } catch (error) {
        warnings.push(`读取 ${configFile.path} 失败：${(error as Error).message}`);
      }
    } else {
      warnings.push('未找到可读取的配置文件。');
    }

    return {
      game,
      configFile,
      settings,
      supported,
      values: settings?.values ?? {},
      whitelistStatus: this.whitelistStatus(game),
      warnings,
    };
  }

  /**
   * Add directories of discovered/confirmed config candidates to the roots the
   * adapter searches. This is how an automatically located file becomes
   * readable without rewriting the installation record.
   */
  private async gameWithDiscoveredRoots(game: GameInstallation): Promise<GameInstallation> {
    const record = await this.store.getConfigPaths(game.id);
    if (!record) return game;
    const extra = record.candidates
      .filter((candidate) => candidate.verified || candidate.grade !== 'low')
      .map((candidate) => path.dirname(candidate.path));
    if (extra.length === 0) return game;
    const roots = [...new Set([...game.configRoots, ...extra])];
    return { ...game, configRoots: roots };
  }

  /* ---------------------------------------------------------------- */
  /* Analysis & recommendation                                         */
  /* ---------------------------------------------------------------- */

  async analyze(gameId: string): Promise<GameAnalysis> {
    const profile = await this.readProfile(gameId);
    const hardware = (await this.getHardware()) ?? emptyHardware();
    const analysis = analyzeGame({
      game: profile.game,
      settings: profile.supported,
      currentValues: profile.values,
      hardware,
    });
    await this.log({
      action: 'analyze',
      gameId,
      planId: null,
      result: 'ok',
      message: `已分析 ${profile.game.name}。`,
      backupPath: null,
      details: { score: analysis.score, bottleneck: analysis.bottleneck },
    });
    return analysis;
  }

  async recommend(gameId: string, preset: PresetId): Promise<Recommendation> {
    const profile = await this.readProfile(gameId);
    const hardware = (await this.getHardware()) ?? emptyHardware();
    const score = scoreHardware(hardware);
    const writableSettings = this.writableSettings(profile.game, profile.supported);
    const { operations, skipped } = buildOperations(writableSettings, profile.values, preset, score);
    const warnings = skipped
      .filter((entry) => !entry.reason.includes('无需修改'))
      .slice(0, 8)
      .map((entry) => `${entry.setting}：${entry.reason}`);
    if (!profile.whitelistStatus.verified) warnings.unshift(profile.whitelistStatus.reason);

    return {
      gameId,
      preset,
      score,
      operations,
      rationale: operations.map((operation) => operation.reason),
      warnings,
    };
  }

  private writableSettings(game: GameInstallation, supported: SettingDefinition[]): SettingDefinition[] {
    const match = findWhitelistForGame(this.knowledge, game);
    if (!match.matched) return [];
    const allowed = new Set(
      match.whitelist.settings.map((setting) => `${setting.section.toLowerCase()}::${setting.key.toLowerCase()}`),
    );
    return supported.filter((setting) =>
      allowed.has(`${setting.section.toLowerCase()}::${setting.key.toLowerCase()}`),
    );
  }

  /* ---------------------------------------------------------------- */
  /* Preview & apply                                                   */
  /* ---------------------------------------------------------------- */

  async previewPatch(gameId: string, preset: PresetId): Promise<PreviewResult> {
    const profile = await this.readProfile(gameId);
    const hardware = (await this.getHardware()) ?? emptyHardware();
    const score = scoreHardware(hardware);
    const analysis = analyzeGame({
      game: profile.game,
      settings: profile.supported,
      currentValues: profile.values,
      hardware,
    });

    const writableSettings = this.writableSettings(profile.game, profile.supported);
    const built = buildOperations(writableSettings, profile.values, preset, score);
    const warnings = [...profile.warnings];

    if (!profile.configFile || !profile.settings) {
      return this.refusal(profile, preset, built.operations, built.skipped, warnings, analysis, '未找到可读取的配置文件。');
    }

    if (!profile.whitelistStatus.matched || !profile.whitelistStatus.verified || !profile.whitelistStatus.versionMatched) {
      // No verified whitelist: fall back to keys the game itself has written.
      try {
        const trial = await this.previewTrial(gameId, { preset });
        return {
          game: profile.game,
          preset,
          configFile: trial.plan.configFile,
          writeAllowed: true,
          refusal: null,
          operations: trial.plan.operations,
          skipped: [],
          warnings: [...warnings, '学习模式：只修改游戏自身写入过、并已通过学习的键。'],
          plan: trial.plan,
          analysis,
        };
      } catch (error) {
        return this.refusal(
          profile,
          preset,
          [],
          [],
          warnings,
          analysis,
          (error as Error).message,
        );
      }
    }

    if (built.operations.length === 0) {
      return this.refusal(
        profile,
        preset,
        [],
        built.skipped,
        warnings,
        analysis,
        '当前配置已经符合该预设，没有可应用的修改。',
      );
    }

    const document = profile.settings.document;
    if (document.problems.length > 0) {
      return this.refusal(
        profile,
        preset,
        built.operations,
        built.skipped,
        warnings,
        analysis,
        '配置文件包含无法安全解析的结构（未知行），已拒绝生成写入计划。',
      );
    }

    // Validate against the per-game whitelist before anything is persisted.
    const patch: GamePatch = {
      gameId,
      preset,
      operations: built.operations.map((operation) => ({
        section: operation.section,
        key: operation.key,
        value: operation.after,
      })),
    };
    const validation = await this.adapter.validatePatch(patch, { game: profile.game, knowledge: [] });
    if (!validation.ok) {
      const reason = validation.issues
        .filter((issue) => issue.severity === 'error')
        .map((issue) => issue.message)
        .join('；');
      return this.refusal(profile, preset, built.operations, built.skipped, warnings, analysis, reason);
    }

    const edits = built.operations.map((operation) => ({
      section: operation.section,
      key: operation.key,
      value: operation.after,
    }));
    const edited = applyEdits(document, edits);
    if (edited.problems.length > 0) {
      return this.refusal(
        profile,
        preset,
        built.operations,
        built.skipped,
        warnings,
        analysis,
        `无法应用修改：${edited.problems.join('；')}`,
      );
    }

    const candidateContent = serializeIni(edited.doc);
    const originalBuffer = await fs.readFile(profile.configFile.path);
    const originalHash = sha256(originalBuffer);
    const candidateBuffer = encodeIniText(candidateContent, edited.doc.encoding);
    const expectedHash = sha256(candidateBuffer);

    const now = this.clock();
    const plan: PatchPlan = {
      id: newPlanId(),
      createdAt: now.toISOString(),
      expiresAt: planExpiry(now),
      gameId,
      gameName: profile.game.name,
      engine: profile.game.engine,
      preset,
      configFile: profile.configFile,
      originalHash,
      expectedHash,
      encoding: edited.doc.encoding,
      operations: built.operations,
      candidateContent,
      status: 'pending',
      warnings,
    };
    await this.store.savePlan(plan);

    await this.log({
      action: 'preview',
      gameId,
      planId: plan.id,
      result: 'ok',
      message: `生成 ${presetLabel(preset)} 预览，共 ${plan.operations.length} 项修改。`,
      backupPath: null,
      details: { file: profile.configFile.path, expectedHash },
    });

    return {
      game: profile.game,
      preset,
      configFile: profile.configFile,
      writeAllowed: true,
      refusal: null,
      operations: built.operations,
      skipped: built.skipped,
      warnings,
      plan,
      analysis,
    };
  }

  private refusal(
    profile: ProfileView,
    preset: PresetId,
    operations: PatchOperation[],
    skipped: Array<{ setting: string; reason: string }>,
    warnings: string[],
    analysis: GameAnalysis,
    reason: string,
  ): PreviewResult {
    return {
      game: profile.game,
      preset,
      configFile: profile.configFile,
      writeAllowed: false,
      refusal: reason,
      operations,
      skipped,
      warnings,
      plan: null,
      analysis,
    };
  }

  private executorDependencies(): ExecutorDependencies {
    return {
      store: this.store,
      approval: this.approval,
      clock: this.clock,
      isGameRunning: (gameId) => this.isGameRunning(gameId),
      resolveAllowedRoots: async (filePath) => {
        const games = await this.listGames();
        const roots = new Set<string>();
        for (const game of games) {
          for (const root of game.configRoots) {
            if (isInside(filePath, root)) roots.add(root);
          }
          const record = await this.store.getConfigPaths(game.id);
          for (const candidate of record?.candidates ?? []) {
            const root = path.dirname(candidate.path);
            if (isInside(filePath, root)) roots.add(root);
          }
        }
        return [...roots];
      },
    };
  }

  async applyPatch(planId: string): Promise<ApplyResult> {
    await this.init();
    const plan = await this.store.getPlan(planId);
    if (plan) {
      // Re-validate the whitelist against the game as it exists now.
      const games = await this.listGames();
      const game = games.find((entry) => entry.id === plan.gameId);
      if (!game) {
        return {
          ok: false,
          code: 'PATH_REJECTED',
          message: '计划对应的游戏已不存在，请重新扫描并生成预览。',
          refused: true,
          rollback: 'not-needed',
          backup: null,
        };
      }
      const validation = await this.adapter.validatePatch(
        {
          gameId: plan.gameId,
          preset: plan.preset,
          operations: plan.operations.map((operation) => ({
            section: operation.section,
            key: operation.key,
            value: operation.after,
          })),
        },
        { game, knowledge: [] },
      );

      // Authorization is either a verified whitelist entry, or evidence that
      // the game itself wrote this key (learning) and never rejected it.
      const learning = await this.store.getLearning(plan.gameId);
      const missing = plan.operations.filter((operation) => {
        const key = learning?.keys[learnedKeyId(operation.section, operation.key)];
        return !key || key.state === 'rejected';
      });
      if (!validation.ok && missing.length > 0) {
        const names = missing
          .map((operation) => `${operation.section}::${operation.key}`)
          .join('；');
        const reason =
          `白名单未验证，且以下键尚未通过游戏学习（或已被游戏拒绝）：${names}。` +
          '请先在游戏内修改一次画质设置并完成学习。';
        await this.log({
          action: 'refuse',
          gameId: plan.gameId,
          planId,
          result: 'refused',
          message: reason,
          backupPath: null,
          details: { issues: validation.issues, missing },
        });
        return {
          ok: false,
          code: 'PATH_REJECTED',
          message: reason,
          refused: true,
          rollback: 'not-needed',
          backup: null,
        };
      }
    }
    return applyPlan(planId, this.executorDependencies());
  }

  async restore(backupId: string): Promise<RestoreResult> {
    await this.init();
    return restoreBackup(backupId, this.executorDependencies());
  }

  /**
   * Copy the current config into the backup store without changing it.
   *
   * This is a read of the game file and a write inside the tool's own data
   * directory, so it does not need approval; it cannot alter the game.
   */
  async backupProfile(gameId: string): Promise<BackupRecord> {
    const profile = await this.readProfile(gameId);
    if (!profile.configFile) {
      throw new GameTunerError('NO_CONFIG_FILE', '该游戏没有可备份的配置文件。');
    }
    const record = await createManualBackup(
      this.store,
      profile.configFile.path,
      gameId,
      this.clock(),
    );
    await this.log({
      action: 'read',
      gameId,
      planId: null,
      result: 'ok',
      message: `已备份 ${path.basename(profile.configFile.path)}。`,
      backupPath: record.backupPath,
      details: { sha256: record.sha256, sizeBytes: record.sizeBytes },
    });
    return record;
  }

  /* ---------------------------------------------------------------- */
  /* Config path discovery                                             */
  /* ---------------------------------------------------------------- */

  async getConfigPaths(gameId: string): Promise<ConfigPathRecord | null> {
    await this.init();
    return this.store.getConfigPaths(gameId);
  }

  async getAgentRun(runId: string): Promise<AgentRun | null> {
    await this.init();
    return this.store.getAgentRun(runId);
  }

  private knownKeysFor(game: GameInstallation): string[] {
    const match = findWhitelistForGame(this.knowledge, game);
    if (!match.matched) return [];
    return match.whitelist.settings.map((setting) => setting.key);
  }

  private whitelistSummaryFor(game: GameInstallation): string {
    const match = findWhitelistForGame(this.knowledge, game);
    if (!match.matched) return '该游戏没有匹配的白名单条目。';
    const whitelist = match.whitelist;
    return [
      `游戏 ${whitelist.gameName}`,
      `引擎版本要求 ${whitelist.engineVersions.join(',') || '未限定'}`,
      `已验证=${whitelist.verified}`,
      `可写键 ${whitelist.settings.map((setting) => setting.key).join(',')}`,
    ].join('；');
  }

  /**
   * Discover the game's配置文件.
   *
   * Local probing and verification always run. The web agent runs only when the
   * local result is not already high-confidence, a model provider is
   * configured, and `allowWeb` is true. Agent output is treated as hypotheses:
   * every one is expanded against known roots and re-verified locally.
   */
  async discoverConfig(
    gameId: string,
    options: {
      allowWeb?: boolean;
      refresh?: boolean;
      /** Run the agent even when a high-confidence local candidate exists. */
      forceAgent?: boolean;
      /** Require the agent to search and fetch before submitting. */
      webFirst?: boolean;
      provider?: ChatProvider | null;
      web?: WebPort | null;
      signal?: AbortSignal;
    } = {},
  ): Promise<DiscoveryResult> {
    const started = Date.now();
    await this.init();
    const game = await this.getGame(gameId);
    const roots = discoveryRootsFor(game, this.env);
    const knownKeys = this.knownKeysFor(game);
    const notes: string[] = [];

    const stored =
      (await this.store.getConfigPaths(gameId)) ??
      ({ candidates: [], verifiedPath: null, updatedAt: this.clock().toISOString() } as ConfigPathRecord);
    // Drop stored candidates that fall outside the current read scope.
    const storedCandidates = stored.candidates.filter((candidate) =>
      isPathInsideAny(candidate.path, roots.roots),
    );

    const localRaw = await probeLocalCandidates(game, roots);
    const verifiedLocal: ConfigPathCandidate[] = [];
    for (const raw of localRaw.slice(0, 120)) {
      const verified = await verifyConfigCandidate(raw, game, {
        roots,
        knownKeys,
        now: this.clock(),
      });
      if (verified) verifiedLocal.push(verified.candidate);
    }

    let candidates = mergeCandidates(storedCandidates, verifiedLocal);
    const bestLocal = candidates[0];
    const sufficient = bestLocal !== undefined && bestLocal.confidence >= 75;
    const shouldRunAgent = options.forceAgent === true || !sufficient;
    const allowWeb = options.allowWeb !== false;

    if (!allowWeb) {
      notes.push('已禁用联网研究：仅本地探测与验证。');
    }

    let usedAgent = false;
    let degraded = false;
    let runId: string | null = null;

    if (shouldRunAgent) {
      const provider = options.provider === undefined ? this.provider : options.provider;
      const web = options.web === undefined ? this.web : options.web;

      if (!allowWeb) {
        // The note above already explains the local-only mode.
      } else if (!provider) {
        notes.push(
          '未配置模型 API Key（GAME_TUNER_LLM_API_KEY / DEEPSEEK_API_KEY），已跳过 Agent，仅本地探测。',
        );
      } else {
        const webFirst = options.webFirst === true && web !== null;
        if (options.webFirst === true && web === null) {
          notes.push('未配置搜索后端，已忽略“联网优先”要求。');
        }
        const result = await runConfigDiscoveryAgent({
          game,
          roots,
          localCandidates: candidates,
          knownKeys,
          whitelistSummary: this.whitelistSummaryFor(game),
          provider,
          web,
          webFirst,
          signal: options.signal,
          now: this.clock,
        });
        usedAgent = true;
        runId = result.run.id;
        degraded = result.run.degraded;
        await this.store.saveAgentRun(result.run);

        if (result.run.error) notes.push(`Agent：${result.run.error}`);
        if (!web) notes.push('Agent 在无网络搜索的情况下运行（仅本地工具）。');
        notes.push(
          `Agent 提交 ${result.hypotheses.length} 个假设（${result.run.steps.length} 步）。`,
        );

        const expanded: Array<{ raw: ReturnType<typeof expandHypothesis>[number]; rationale: string }> = [];
        for (const hypothesis of result.hypotheses) {
          for (const raw of expandHypothesis(hypothesis, game, roots)) {
            expanded.push({ raw, rationale: hypothesis.rationale });
          }
        }

        const seen = new Set<string>();
        const verifiedAgent: ConfigPathCandidate[] = [];
        for (const item of expanded.slice(0, 60)) {
          const key = item.raw.path.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          const verified = await verifyConfigCandidate(item.raw, game, {
            roots,
            knownKeys,
            now: this.clock(),
            runId,
          });
          if (!verified) continue;
          if (item.rationale) {
            verified.candidate.evidence.push(`Agent：${item.rationale.slice(0, 200)}`);
          }
          verifiedAgent.push(verified.candidate);
        }
        candidates = mergeCandidates(candidates, verifiedAgent);
        notes.push(`Agent 候选通过本地验证 ${verifiedAgent.length} 个。`);
      }
    } else {
      notes.push('本地已找到高置信配置，未调用 Agent。');
    }
    const existingPaths = new Set<string>();
    for (const candidate of candidates) {
      try {
        await fs.stat(candidate.path);
        existingPaths.add(candidate.path.toLowerCase());
      } catch {
        /* keep the record, but it is no longer a valid candidate */
      }
    }
    candidates = candidates.filter((candidate) => existingPaths.has(candidate.path.toLowerCase()));

    let verifiedPath = stored.verifiedPath;
    if (verifiedPath && !existingPaths.has(verifiedPath.toLowerCase())) verifiedPath = null;
    for (const candidate of candidates) {
      candidate.verified = verifiedPath !== null && candidate.path.toLowerCase() === verifiedPath.toLowerCase();
    }

    const record: ConfigPathRecord = {
      candidates,
      verifiedPath,
      updatedAt: this.clock().toISOString(),
    };
    await this.store.setConfigPaths(gameId, record);

    await this.log({
      action: 'read',
      gameId,
      planId: null,
      result: 'ok',
      message: `配置路径发现完成：${candidates.length} 个候选${usedAgent ? '（含 Agent 研究）' : ''}。`,
      backupPath: null,
      details: {
        runId,
        best: candidates[0]?.path ?? null,
        usedAgent,
        degraded,
        notes,
      },
    });

    return {
      gameId,
      runId,
      candidates,
      best: candidates[0] ?? null,
      verifiedPath,
      usedAgent,
      degraded,
      notes,
      durationMs: Date.now() - started,
    };
  }

  /** Confirm a discovered path as the game's configuration file. */
  async confirmConfigPath(
    gameId: string,
    candidatePath: string,
    note?: string,
  ): Promise<{
    ok: boolean;
    reason: string | null;
    candidate: ConfigPathCandidate | null;
    record: ConfigPathRecord;
  }> {
    await this.init();
    const game = await this.getGame(gameId);
    const roots = discoveryRootsFor(game, this.env);
    const resolved = path.resolve(candidatePath);
    const verified = await verifyConfigCandidate(
      {
        path: resolved,
        root: path.dirname(resolved),
        template: null,
        source: 'manual',
        origin: '用户确认',
      },
      game,
      { roots, knownKeys: this.knownKeysFor(game), now: this.clock() },
    );

    const stored =
      (await this.store.getConfigPaths(gameId)) ?? {
        candidates: [],
        verifiedPath: null,
        updatedAt: this.clock().toISOString(),
      };

    if (!verified) {
      return {
        ok: false,
        reason: '该路径不存在、无法安全解析，或不在允许的配置范围内。',
        candidate: null,
        record: stored,
      };
    }

    if (verified.candidate.confidence < 60) {
      return {
        ok: false,
        reason: `该路径的验证分数过低（${verified.candidate.confidence}），不能作为生效配置。`,
        candidate: verified.candidate,
        record: stored,
      };
    }

    const candidate: ConfigPathCandidate = {
      ...verified.candidate,
      verified: true,
      evidence: [...verified.candidate.evidence, note ? `用户说明：${note}` : '用户确认'],
    };
    const record: ConfigPathRecord = {
      candidates: mergeCandidates(stored.candidates, [candidate]),
      verifiedPath: candidate.path,
      updatedAt: this.clock().toISOString(),
    };
    await this.store.setConfigPaths(gameId, record);

    await this.log({
      action: 'read',
      gameId,
      planId: null,
      result: 'ok',
      message: `用户确认配置文件：${candidate.path}`,
      backupPath: null,
      details: { confidence: candidate.confidence, note: note ?? null },
    });

    return { ok: true, reason: null, candidate, record };
  }

  /* ---------------------------------------------------------------- */
  /* Learning & trials                                                 */
  /* ---------------------------------------------------------------- */

  async getLearning(gameId: string): Promise<GameLearning | null> {
    await this.init();
    return this.store.getLearning(gameId);
  }

  private async requireConfig(gameId: string): Promise<{
    game: GameInstallation;
    file: ConfigFile;
    doc: import('./types.js').IniDocument;
  }> {
    const profile = await this.readProfile(gameId);
    if (!profile.configFile || !profile.settings) {
      throw new GameTunerError('NO_CONFIG_FILE', '该游戏没有可读取的配置文件，无法学习或试运行。');
    }
    return { game: profile.game, file: profile.configFile, doc: profile.settings.document };
  }

  /** Record a baseline snapshot; the game's own future writes become evidence. */
  async learnSnapshot(gameId: string): Promise<{
    learning: GameLearning;
    hash: string;
    valuesCount: number;
    at: string;
  }> {
    const { game, file } = await this.requireConfig(gameId);
    const snapshot = await readLearningSnapshot(file.path);
    const learning = (await this.store.getLearning(gameId)) ?? emptyLearning(game, file.path);
    learning.configPath = file.path;
    learning.baseline = snapshot;
    learning.updatedAt = this.clock().toISOString();
    await this.store.setLearning(gameId, learning);

    await this.log({
      action: 'read',
      gameId,
      planId: null,
      result: 'ok',
      message: `已记录学习基线（${Object.keys(snapshot.values).length} 个键）。`,
      backupPath: null,
      details: { file: file.path, hash: snapshot.hash },
    });

    return {
      learning,
      hash: snapshot.hash,
      valuesCount: Object.keys(snapshot.values).length,
      at: snapshot.at,
    };
  }

  /**
   * Compare the current file with the baseline and learn every key the game
   * changed itself. A new baseline replaces the old one afterwards.
   */
  async learnDiff(gameId: string): Promise<LearningDiff> {
    const { game, file } = await this.requireConfig(gameId);
    const current = await readLearningSnapshot(file.path);
    let learning = (await this.store.getLearning(gameId)) ?? emptyLearning(game, file.path);
    const baselineAt = learning.baseline?.at ?? null;
    const changes = learning.baseline
      ? diffSnapshots(learning.baseline.values, current.values)
      : [];
    const learned = learnFromChanges(learning, changes, this.clock());
    learning.configPath = file.path;
    learning.baseline = current;
    learning.updatedAt = this.clock().toISOString();
    await this.store.setLearning(gameId, learning);

    await this.log({
      action: 'read',
      gameId,
      planId: null,
      result: 'ok',
      message: baselineAt
        ? `学习到 ${learned.length} 个由游戏写入的键（共检测到 ${changes.length} 处变化）。`
        : '已建立学习基线，请在游戏内修改设置后再次学习。',
      backupPath: null,
      details: { file: file.path, changes: changes.length, learned: learned.length },
    });

    return {
      gameId,
      configPath: file.path,
      changes,
      learned,
      baselineAt,
      currentHash: current.hash,
    };
  }

  /** Build a trial plan over learned keys (no whitelist requirement). */
  async previewTrial(
    gameId: string,
    options: { preset?: PresetId; changes?: TrialChange[]; maxChanges?: number } = {},
  ): Promise<{ plan: PatchPlan; changes: TrialChange[]; warnings: string[] }> {
    const { game, file, doc } = await this.requireConfig(gameId);
    if (doc.problems.length > 0) {
      throw new GameTunerError(
        'UNSAFE_CONFIG',
        `配置文件包含无法识别的内容，不能试运行：${doc.problems.join('；')}`,
      );
    }

    const learning =
      (await this.store.getLearning(gameId)) ?? emptyLearning(game, file.path);
    if (Object.keys(learning.keys).length === 0) {
      throw new GameTunerError(
        'NO_LEARNED_KEYS',
        '还没有学习到任何可调键。请先记录基线，在游戏内修改一次画质设置并完成学习。',
      );
    }
    const preset = options.preset ?? 'balanced';
    let changes: TrialChange[];
    if (options.changes && options.changes.length > 0) {
      changes = options.changes.slice(0, 8);
    } else {
      changes = buildTrialChanges(learning, preset, { maxChanges: options.maxChanges ?? 4 });
    }
    if (changes.length === 0) {
      throw new GameTunerError(
        'NO_TRIAL_CHANGES',
        '已学习的键当前已经是该档位（无需试运行）。请换一个档位，或先在游戏内改成其它画质再学习。',
      );
    }

    const warnings: string[] = [];
    const edits: Array<{ section: string; key: string; value: string }> = [];
    for (const change of changes) {
      const id = learnedKeyId(change.section, change.key);
      if (!learning.keys[id]) {
        throw new GameTunerError('NOT_LEARNED', `键 ${id} 尚未通过游戏行为学习到，不能试运行。`);
      }
      if (!/^[^\r\n=]{0,64}$/.test(change.after)) {
        throw new GameTunerError('BAD_VALUE', `试运行值非法：${change.after}`);
      }
      const existing = getValue(doc, change.section, change.key);
      if (existing === null) {
        warnings.push(`${change.key} 不在当前配置文件中，已跳过。`);
        continue;
      }
      edits.push({ section: change.section, key: change.key, value: change.after });
    }
    if (edits.length === 0) {
      throw new GameTunerError('NO_TRIAL_CHANGES', '所有试运行键都不在配置文件中。');
    }

    const edited = applyEdits(doc, edits, { insertMissing: false });
    if (edited.problems.length > 0) {
      throw new GameTunerError('UNSAFE_CONFIG', `无法生成试运行候选：${edited.problems.join('；')}`);
    }
    const candidateContent = serializeIni(edited.doc);
    const originalBuffer = await fs.readFile(file.path);
    const encoding = edited.doc.encoding;
    const candidateBuffer = encodeIniText(candidateContent, encoding);
    const now = this.clock();

    const plan: PatchPlan = {
      id: newPlanId(),
      createdAt: now.toISOString(),
      expiresAt: planExpiry(now),
      gameId,
      gameName: game.name,
      engine: game.engine,
      preset,
      configFile: file,
      originalHash: sha256(originalBuffer),
      expectedHash: sha256(candidateBuffer),
      encoding,
      operations: changes.map((change) => ({
        section: change.section,
        key: change.key,
        before: change.before,
        after: change.after,
        reason: `试运行：${categorizeKey(change.key)}（学习键，未验证）`,
      })),
      candidateContent,
      status: 'pending',
      warnings,
    };
    await this.store.savePlan(plan);

    await this.log({
      action: 'preview',
      gameId,
      planId: plan.id,
      result: 'ok',
      message: `生成试运行计划，共 ${plan.operations.length} 项（学习键）。`,
      backupPath: null,
      details: { file: file.path, preview: true },
    });

    return { plan, changes, warnings };
  }

  /** Apply a saved trial plan; the result becomes a pending trial to verify. */
  async applyTrial(planId: string): Promise<{
    result: ApplyResult;
    trial: TrialRecord | null;
  }> {
    const plan = await this.store.getPlan(planId);
    if (!plan) {
      return {
        result: {
          ok: false,
          code: 'PLAN_NOT_FOUND',
          message: '找不到试运行计划。',
          refused: true,
          rollback: 'not-needed',
          backup: null,
        },
        trial: null,
      };
    }

    const result = await applyPlan(planId, this.executorDependencies());
    if (!result.ok) return { result, trial: null };

    const now = this.clock();
    const trial: TrialRecord = {
      id: `trial-${randomUUID()}`,
      planId,
      backupId: result.backup.id,
      changes: plan.operations.map((operation) => ({
        section: operation.section,
        key: operation.key,
        before: operation.before,
        after: operation.after,
      })),
      state: 'pending',
      createdAt: now.toISOString(),
      verifiedAt: null,
      note: null,
    };

    const game = await this.getGame(plan.gameId);
    const learning =
      (await this.store.getLearning(plan.gameId)) ?? emptyLearning(game, plan.configFile.path);
    for (const change of trial.changes) {
      const id = learnedKeyId(change.section, change.key);
      const key: LearnedKey = learning.keys[id] ?? {
        section: change.section,
        key: change.key,
        category: categorizeKey(change.key),
        currentValue: change.before,
        observedValues: [],
        state: 'candidate',
        firstSeen: now.toISOString(),
        lastSeen: now.toISOString(),
        lastTrialId: null,
      };
      key.currentValue = change.after;
      key.state = 'trial-pending';
      key.lastTrialId = trial.id;
      key.lastSeen = now.toISOString();
      learning.keys[id] = key;
    }
    learning.trials.unshift(trial);
    learning.trials = learning.trials.slice(0, 20);
    learning.updatedAt = now.toISOString();
    await this.store.setLearning(plan.gameId, learning);

    await this.log({
      action: 'apply',
      gameId: plan.gameId,
      planId,
      result: 'ok',
      message: `试运行已写入 ${trial.changes.length} 项，等待游戏退出后验证。`,
      backupPath: result.backup.backupPath,
      details: { trialId: trial.id },
    });

    return { result, trial };
  }

  /**
   * Verify the latest pending trial after the game exited.
   *
   * Honored values become available settings; reverted values are marked
   * rejected and the pre-trial backup is restored.
   */
  async verifyTrial(
    gameId: string,
    trialId?: string,
  ): Promise<{
    trial: TrialRecord;
    honored: TrialChange[];
    reverted: TrialChange[];
    restored: RestoreResult | null;
  }> {
    const learning = await this.store.getLearning(gameId);
    if (!learning) throw new GameTunerError('NO_LEARNING', '该游戏还没有学习记录。');
    const trial = trialId
      ? learning.trials.find((entry) => entry.id === trialId)
      : learning.trials.find((entry) => entry.state === 'pending');
    if (!trial) throw new GameTunerError('TRIAL_NOT_FOUND', '没有待验证的试运行。');

    const plan = await this.store.getPlan(trial.planId);
    if (!plan) throw new GameTunerError('PLAN_NOT_FOUND', '试运行对应的计划已不存在。');
    const values = (await readConfigValues(plan.configFile.path)) ?? {};
    const { honored, reverted } = evaluateTrial(trial.changes, values);
    const now = this.clock();

    for (const change of honored) {
      const key = learning.keys[learnedKeyId(change.section, change.key)];
      if (key) {
        key.state = 'honored';
        key.currentValue = change.after;
      }
    }
    for (const change of reverted) {
      const key = learning.keys[learnedKeyId(change.section, change.key)];
      if (key) {
        key.state = 'rejected';
        key.currentValue = values[learnedKeyId(change.section, change.key)] ?? key.currentValue;
      }
    }

    trial.state = reverted.length === 0 ? 'honored' : 'rejected';
    trial.verifiedAt = now.toISOString();
    trial.note =
      reverted.length === 0
        ? `游戏保留了全部 ${honored.length} 项。`
        : `游戏回写了 ${reverted.length} 项，已标记不支持。`;

    let restored: RestoreResult | null = null;
    if (reverted.length > 0 && trial.backupId) {
      restored = await restoreBackup(trial.backupId, this.executorDependencies());
      if (!restored.ok) {
        trial.note += ` 自动恢复失败：${restored.message}`;
      }
    }

    learning.updatedAt = now.toISOString();
    await this.store.setLearning(gameId, learning);

    await this.log({
      action: restored?.ok ? 'restore' : 'apply',
      gameId,
      planId: trial.planId,
      result: 'ok',
      message: trial.note,
      backupPath: restored?.rollbackBackup?.backupPath ?? null,
      details: { trialId: trial.id, honored: honored.length, reverted: reverted.length },
    });

    return { trial, honored, reverted, restored };
  }

  /** Restore the pre-trial backup explicitly. */
  async rollbackTrial(gameId: string, trialId: string): Promise<RestoreResult> {
    const learning = await this.store.getLearning(gameId);
    const trial = learning?.trials.find((entry) => entry.id === trialId);
    if (!trial || !trial.backupId) {
      throw new GameTunerError('TRIAL_NOT_FOUND', '找不到该试运行的备份。');
    }
    const restored = await restoreBackup(trial.backupId, this.executorDependencies());
    if (restored.ok && learning) {
      trial.note = (trial.note ?? '') + ' 用户已手动回滚。';
      learning.updatedAt = this.clock().toISOString();
      await this.store.setLearning(gameId, learning);
    }
    return restored;
  }

  /* ---------------------------------------------------------------- */
  /* History                                                           */
  /* ---------------------------------------------------------------- */

  async listBackups(): Promise<BackupRecord[]> {
    await this.init();
    return this.store.listBackups();
  }

  async listPlans(limit = 20): Promise<PatchPlan[]> {
    await this.init();
    return this.store.listPlans(limit);
  }

  async listLogs(limit = 100): Promise<OperationLogEntry[]> {
    await this.init();
    return this.store.readLog(limit);
  }

  async log(entry: Omit<OperationLogEntry, 'id' | 'at'>): Promise<void> {
    await this.store.appendLog({
      ...entry,
      id: randomUUID(),
      at: this.clock().toISOString(),
    });
  }

  async snapshot(): Promise<DashboardSnapshot> {
    await this.init();
    const [hardware, games, logs, backups] = await Promise.all([
      this.getHardware(),
      this.listGames(),
      this.listLogs(20),
      this.listBackups(),
    ]);
    let running: RunningGame[] = [];
    try {
      running = (await this.listRunning()).games.map((entry) => ({
        pid: entry.pid,
        name: entry.name,
        executablePath: null,
        gameId: entry.gameId,
      }));
    } catch {
      running = [];
    }
    return {
      hardware,
      score: hardware ? scoreHardware(hardware) : null,
      games,
      running,
      recentLogs: logs,
      backups: backups.slice(0, 10),
      knowledge: {
        entries: this.knowledge.length,
        verified: this.knowledge.filter((entry) => entry.verified).length,
        issues: this.knowledgeIssues,
      },
      dataDir: this.dataDir,
      generatedAt: this.clock().toISOString(),
    };
  }

  /** Render the current file for diff-style display. */
  async readRawConfig(gameId: string): Promise<{ path: string; content: string } | null> {
    const profile = await this.readProfile(gameId);
    if (!profile.settings) return null;
    return { path: profile.configFile?.path ?? '', content: serializeIni(profile.settings.document) };
  }

  /** Base64 of the original file, used to show a byte-accurate preview. */
  async readConfigBuffer(gameId: string): Promise<{ path: string; base64: string } | null> {
    const profile = await this.readProfile(gameId);
    if (!profile.configFile) return null;
    const buffer = await fs.readFile(profile.configFile.path);
    return { path: profile.configFile.path, base64: buffer.toString('base64') };
  }

  /** Exposed for the CLI and tests: the generic UE setting catalogue. */
  static genericSettings(): SettingDefinition[] {
    return GENERIC_UE_SETTINGS;
  }
}

export function emptyHardware(): HardwareProfile {
  return {
    capturedAt: new Date(0).toISOString(),
    source: 'unknown',
    cpu: null,
    gpus: [],
    memory: null,
    os: null,
    warnings: ['硬件信息不可用。'],
  };
}
