/**
 * Shared domain types for Game Tuner.
 *
 * Everything here is plain data so that it can cross the DSH tool boundary,
 * the HTTP API boundary and the React UI without adapters.
 */

export type EngineId =
  | 'unreal4'
  | 'unreal5'
  | 'unity'
  | 'source'
  | 'source2'
  | 'custom'
  | 'unknown';

export type PresetId = 'performance' | 'balanced' | 'quality';

export type Confidence = 'high' | 'medium' | 'low' | 'unknown';

/* ------------------------------------------------------------------ */
/* Hardware                                                            */
/* ------------------------------------------------------------------ */

export interface CpuInfo {
  name: string;
  cores: number;
  logicalProcessors: number;
  maxClockMhz: number | null;
}

export interface GpuInfo {
  name: string;
  vendor: string;
  /** Dedicated video memory in bytes; null when the driver reports nothing usable. */
  vramBytes: number | null;
  driverVersion: string | null;
}

export interface MemoryInfo {
  totalBytes: number;
  availableBytes: number | null;
}

export interface OsInfo {
  caption: string;
  version: string;
  build: string;
  architecture: string;
}

export interface HardwareProfile {
  capturedAt: string;
  source: 'cim' | 'device-plugin' | 'manual' | 'unknown';
  cpu: CpuInfo | null;
  gpus: GpuInfo[];
  memory: MemoryInfo | null;
  os: OsInfo | null;
  /** Human readable problems found while probing; never throws on partial data. */
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* Games                                                               */
/* ------------------------------------------------------------------ */

export interface ConfigFile {
  /** Absolute path to the configuration file. */
  path: string;
  kind: 'GameUserSettings' | 'Engine' | 'Scalability' | 'Other';
}

export interface GameInstallation {
  /** Stable id derived from the discovery source and app id or path. */
  id: string;
  name: string;
  engine: EngineId;
  /** Engine version string when evidence exists, e.g. "5.3". */
  engineVersion: string | null;
  installDir: string;
  executable: string | null;
  /** Longest-lived project name evidence found in the install tree. */
  projectName: string | null;
  /** Launcher application id (Steam AppID or Epic AppName) when known. */
  appId: string | null;
  /** Where the game stores its config, confirmed by local evidence. */
  configRoots: string[];
  /** Known source of the discovery (steam, epic, manual, process, known-db). */
  discoveredBy: string[];
  /** Evidence strings that justify the identity, shown in the UI. */
  evidence: string[];
  verifiedConfig: boolean;
  warnings: string[];
}

export interface RunningGame {
  pid: number;
  name: string;
  executablePath: string | null;
  /** Matched installation id when the process maps to a discovered game. */
  gameId: string | null;
}

/* ------------------------------------------------------------------ */
/* Settings & whitelist                                                */
/* ------------------------------------------------------------------ */

export type SettingValueKind = 'int' | 'bool' | 'float' | 'enum' | 'string';

export interface SettingDefinition {
  /** INI section, e.g. "/Script/Engine.GameUserSettings". */
  section: string;
  /** INI key, e.g. "sg.TextureQuality". */
  key: string;
  label: string;
  description: string;
  kind: SettingValueKind;
  /** Allowed values for enum/int settings; empty means "range only". */
  allowedValues?: string[];
  min?: number;
  max?: number;
  /** Maps a quality tier to the value this setting takes at that tier. */
  tiers?: Partial<Record<'low' | 'medium' | 'high' | 'epic', string>>;
  /** True when changing the value is only a heuristic (no engine guarantee). */
  heuristic: boolean;
  /** Where the definition comes from, for auditing. */
  source: string;
}

export interface GameWhitelist {
  gameId: string;
  gameName: string;
  engine: EngineId;
  /** Engine versions this whitelist was validated against, e.g. ["5.3", "5.4"]. */
  engineVersions: string[];
  /** Files this whitelist may touch, relative to a config root. */
  configFiles: Array<{ kind: ConfigFile['kind']; relativePath: string }>;
  settings: SettingDefinition[];
  /** A game is writable only when an operator verified it on a real install. */
  verified: boolean;
  verifiedAt: string | null;
  verifiedBy: string | null;
  evidence: string;
  notes: string;
}

export type WhitelistMatch =
  | { matched: true; whitelist: GameWhitelist; versionMatched: boolean }
  | { matched: false; reason: string };

/* ------------------------------------------------------------------ */
/* Engine adapter contract                                             */
/* ------------------------------------------------------------------ */

export interface GameContext {
  game: GameInstallation;
  /** Entries from the versioned knowledge directory. */
  knowledge: GameWhitelist[];
}

export interface GameSettings {
  file: ConfigFile;
  encoding: IniEncoding;
  values: Record<string, string>;
  document: IniDocument;
}

export interface GamePatch {
  gameId: string;
  preset: PresetId;
  operations: Array<{ section: string; key: string; value: string }>;
}

export interface GameEngineAdapter {
  readonly id: string;
  detect(game: GameContext): Promise<boolean>;
  locateConfig(game: GameContext): Promise<ConfigFile[]>;
  readConfig(file: ConfigFile): Promise<GameSettings>;
  getSupportedSettings(game: GameContext): Promise<SettingDefinition[]>;
  validatePatch(patch: GamePatch, game: GameContext): Promise<ValidationResult>;
}

/* ------------------------------------------------------------------ */
/* INI documents                                                       */
/* ------------------------------------------------------------------ */

export type IniLineType = 'blank' | 'comment' | 'section' | 'key' | 'unknown';

export interface IniLine {
  type: IniLineType;
  /** Exact original text without the line terminator. */
  raw: string;
  /** Line terminator that followed the line ("\r\n", "\n" or ""). */
  eol: string;
  /** Section name for `key` lines and the section's own name for `section` lines. */
  section?: string;
  /** Key as written, including Unreal array prefixes such as "+". */
  key?: string;
  value?: string;
  /** Leading whitespace before the key/section token. */
  indent?: string;
  /** Whitespace between the key and its separator, preserved on rewrite. */
  separatorIndent?: string;
  /** Exactly one of "=" or ":" when the line is a key/value pair. */
  separator?: string;
  /** Whitespace between separator and value. */
  valueIndent?: string;
  /** 1-based line number. */
  lineNumber: number;
}

export type IniEncoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be';

export interface IniDocument {
  /** Original file path, when the document came from disk. */
  path: string | null;
  encoding: IniEncoding;
  /** Newline that dominates the file, used for new lines. */
  eol: string;
  lines: IniLine[];
  /** Duplicate section::key pairs found while parsing (lower-cased keys). */
  duplicateKeys: string[];
  /** Structural problems that make the file unsafe to rewrite. */
  problems: string[];
  /** BOM property, true when the original text started with a BOM. */
  hasBom: boolean;
}

export interface ParsedKey {
  section: string;
  key: string;
  value: string;
  lineNumber: number;
  /** True for Unreal array operations such as "+Key=Value". */
  isArrayOp: boolean;
}

/* ------------------------------------------------------------------ */
/* Patches                                                             */
/* ------------------------------------------------------------------ */

export interface PatchOperation {
  section: string;
  key: string;
  before: string | null;
  after: string;
  /** Why the recommendation changes this value. */
  reason: string;
}

export interface PatchPlan {
  id: string;
  createdAt: string;
  expiresAt: string;
  gameId: string;
  gameName: string;
  engine: EngineId;
  preset: PresetId;
  configFile: ConfigFile;
  /** SHA-256 of the file at preview time. */
  originalHash: string;
  /** SHA-256 of the file after applying the plan, computed at preview time. */
  expectedHash: string;
  encoding: IniEncoding;
  operations: PatchOperation[];
  /** Full text of the candidate file, so apply cannot drift from preview. */
  candidateContent: string;
  status: 'pending' | 'applied' | 'expired' | 'rejected';
  warnings: string[];
}

export interface ValidationIssue {
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
}

export interface BackupRecord {
  id: string;
  planId: string | null;
  gameId: string | null;
  filePath: string;
  backupPath: string;
  sha256: string;
  sizeBytes: number;
  createdAt: string;
}

export interface OperationLogEntry {
  id: string;
  at: string;
  action:
    | 'scan'
    | 'read'
    | 'preview'
    | 'apply'
    | 'restore'
    | 'analyze'
    | 'recommend'
    | 'refuse';
  gameId: string | null;
  planId: string | null;
  result: 'ok' | 'failed' | 'refused';
  message: string;
  backupPath: string | null;
  details: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Analysis                                                            */
/* ------------------------------------------------------------------ */

export interface HardwareScore {
  gpu: number | null;
  cpu: number | null;
  vram: number | null;
  memory: number | null;
  overall: number | null;
  confidence: Confidence;
  notes: string[];
}

export interface BottleneckFinding {
  component: 'gpu' | 'cpu' | 'vram' | 'memory' | 'unknown';
  confidence: Confidence;
  summary: string;
}

export interface GameAnalysis {
  gameId: string;
  hardware: HardwareProfile;
  score: HardwareScore;
  bottleneck: BottleneckFinding;
  settingsMatches: Array<{
    setting: string;
    current: string | null;
    recommended: string;
    verdict: 'below-hardware' | 'matched' | 'above-hardware' | 'unknown';
    note: string;
  }>;
  uncertainty: string[];
}

export interface Recommendation {
  gameId: string;
  preset: PresetId;
  score: HardwareScore;
  operations: PatchOperation[];
  rationale: string[];
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* Config path discovery                                               */
/* ------------------------------------------------------------------ */

export type ConfigPathSource =
  | 'local-probe'
  | 'agent-web'
  | 'agent-knowledge'
  | 'manual';

export interface ConfigPathCandidate {
  /** Absolute path that exists on this machine. */
  path: string;
  /** Directory the candidate was composed from. */
  root: string;
  /** Relative template proposed by the agent, when any. */
  template: string | null;
  source: ConfigPathSource;
  /** 0-100, computed by the verifier. */
  confidence: number;
  grade: 'high' | 'medium' | 'low';
  evidence: string[];
  /** True only after the user confirms this path. */
  verified: boolean;
  discoveredAt: string;
  runId: string | null;
  sizeBytes: number;
  modifiedAt: string | null;
}

export interface AgentRunStep {
  tool: string;
  ok: boolean;
  /** Short, non-secret summary of the arguments. */
  input: string;
  /** SHA-256 of the raw tool result. */
  digest: string;
}

export interface AgentRun {
  id: string;
  gameId: string;
  provider: string;
  model: string | null;
  startedAt: string;
  finishedAt: string;
  steps: AgentRunStep[];
  queries: string[];
  fetches: Array<{ url: string; status: number }>;
  verdict: 'found' | 'uncertain' | 'not-found' | 'failed' | 'skipped';
  degraded: boolean;
  tokens: { input: number; output: number } | null;
  error: string | null;
}

export interface DiscoveryResult {
  gameId: string;
  runId: string | null;
  candidates: ConfigPathCandidate[];
  best: ConfigPathCandidate | null;
  verifiedPath: string | null;
  usedAgent: boolean;
  degraded: boolean;
  notes: string[];
  durationMs: number;
}

export interface ConfigPathRecord {
  candidates: ConfigPathCandidate[];
  verifiedPath: string | null;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/* Learning & trials                                                   */
/* ------------------------------------------------------------------ */

export type LearnedKeyState = 'candidate' | 'trial-pending' | 'honored' | 'rejected';

export interface LearnedKey {
  section: string;
  key: string;
  /** Coarse semantic category inferred from the key name. */
  category: string;
  currentValue: string | null;
  observedValues: string[];
  state: LearnedKeyState;
  firstSeen: string;
  lastSeen: string;
  lastTrialId: string | null;
}

export interface LearningSnapshot {
  hash: string;
  at: string;
  values: Record<string, string>;
}

export interface TrialChange {
  section: string;
  key: string;
  before: string | null;
  after: string;
}

export interface TrialRecord {
  id: string;
  planId: string;
  backupId: string | null;
  changes: TrialChange[];
  state: 'pending' | 'honored' | 'rejected';
  createdAt: string;
  verifiedAt: string | null;
  note: string | null;
}

export interface GameLearning {
  gameId: string;
  configPath: string;
  baseline: LearningSnapshot | null;
  keys: Record<string, LearnedKey>;
  trials: TrialRecord[];
  updatedAt: string;
}

export interface LearningDiff {
  gameId: string;
  configPath: string;
  changes: TrialChange[];
  learned: LearnedKey[];
  baselineAt: string | null;
  currentHash: string;
}
