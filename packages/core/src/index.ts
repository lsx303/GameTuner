export * from './types.js';
export * from './service.js';
export { GameTunerStore, defaultDataDir, storePathsFor } from './store/store.js';
export type { StorePaths } from './store/store.js';
export { sha256, sha256File } from './security/hash.js';
export { inspectPathSafety, isPathInside, pathKey } from './security/path-guard.js';
export { writeFileAtomic, cleanupTempFiles } from './security/atomic-write.js';
export {
  decodeIniBuffer,
  encodeIniText,
  checkRoundTrip,
  UnsupportedEncodingError,
} from './ini/encoding.js';
export {
  parseIniText,
  parseLine,
  serializeIni,
  readIniFile,
  applyEdits,
  listKeys,
  getValue,
  verifyCandidate,
  splitLines,
  IniParseError,
} from './ini/parser.js';
export type { IniEdit, ApplyEditsResult } from './ini/parser.js';
export { probeHardware, parseHardwareJson, formatBytes } from './hardware/probe.js';
export { defaultCommandRunner, runPowerShell } from './system/command.js';
export type { CommandRunner, CommandResult } from './system/command.js';
export { discoverSteamGames, readSteamLibraries, parseAppManifest } from './discovery/steam.js';
export { discoverEpicGames } from './discovery/epic.js';
export { parseVdf, readVdfFile } from './discovery/vdf.js';
export { identifyCandidate, identifyCandidates, installationId } from './discovery/identity.js';
export { listRunningProcesses, matchRunningProcesses } from './discovery/processes.js';
export {
  discoveryRootsFor,
  probeLocalCandidates,
  verifyConfigCandidate,
  expandHypothesis,
  mergeCandidates,
} from './discovery/config-paths.js';
export type {
  RawPathCandidate,
  DiscoveryRoots,
  VerifyOptions,
  VerifyResult,
} from './discovery/config-paths.js';
export { runConfigDiscoveryAgent } from './agent/loop.js';
export {
  OpenAICompatibleProvider,
  createProviderFromEnv,
} from './agent/openai-provider.js';
export { TOOL_SCHEMAS, executeTool } from './agent/tools.js';
export {
  TavilyWebPort,
  BraveWebPort,
  FetchOnlyWebPort,
  PublicWebPort,
  createPublicWebPort,
  createWebPortFromEnv,
  parsePcgamingWikiSearch,
  parseDuckDuckGoResults,
} from './agent/web-providers.js';
export { isPublicHttpUrl, stripHtml, fetchPageText } from './agent/web-utils.js';
export { SYSTEM_PROMPT, buildUserPrompt } from './agent/prompt.js';
export { DEFAULT_AGENT_BUDGET } from './agent/types.js';
export type {
  ChatProvider,
  ChatMessage,
  ChatCompletion,
  ChatToolCall,
  ToolSchema,
  WebPort,
  WebSearchHit,
  AgentBudget,
  Hypothesis,
} from './agent/types.js';
export {
  detectUnrealGame,
  findProjects,
  findExecutables,
  candidateConfigRoots,
  inferEngineFromVersionString,
} from './adapters/unreal/detect.js';
export { readExecutableProductVersion } from './system/file-version.js';
export {
  learnedKeyId,
  categorizeKey,
  readLearningSnapshot,
  diffSnapshots,
  learnFromChanges,
  emptyLearning,
  trialValueFor,
  buildTrialChanges,
  evaluateTrial,
  readConfigValues,
} from './learning/learning.js';
export { UnrealAdapter, validateValue } from './adapters/unreal/adapter.js';
export {
  GENERIC_UE_SETTINGS,
  UE_QUALITY_SECTION,
  findSetting,
} from './adapters/unreal/settings-catalog.js';
export {
  loadKnowledgeDirectory,
  findWhitelistForGame,
  matchKnowledgeEntry,
  knowledgeToWhitelist,
  validateKnowledgeEntry,
} from './knowledge/knowledge.js';
export type { GameKnowledgeEntry, KnowledgeMatchRules } from './knowledge/knowledge.js';
export {
  scoreHardware,
  scoreGpu,
  primaryGpu,
  scoreCpu,
  scoreVram,
  scoreMemory,
  hardwareSummary,
  TIER_ORDER,
  tierIndex,
} from './recommendation/score.js';
export type { QualityTier } from './recommendation/score.js';
export { PRESETS, presetLabel, buildOperations, chooseTier } from './recommendation/presets.js';
export { analyzeGame, findBottleneck } from './recommendation/analyze.js';
export {
  applyPlan,
  restoreBackup,
  savePlan,
  newPlanId,
  planExpiry,
  createManualBackup,
  PLAN_TTL_MINUTES,
} from './executor/transaction.js';
export type {
  ApprovalGateway,
  ApprovalOutcome,
  ApprovalRequest,
  ApplyResult,
  ApplySuccess,
  ApplyFailure,
  ApplyFailureCode,
  ExecutorDependencies,
  RestoreResult,
} from './executor/transaction.js';
