/**
 * Mock backend for the standalone prototype.
 *
 * The DSH panel calls `/game-tuner/api/*`. Outside DSH that server does not
 * exist, so this module answers the same shapes with fixture data. It is only
 * imported by `main.jsx`; the real plugin never loads it.
 */

const mockJobs = {};
const games = [
  {
    id: 'steam:1086940',
    name: '示例 UE5 游戏（原型数据）',
    engine: 'unreal5',
    engineVersion: '5.3',
    installDir: 'D:\\SteamLibrary\\steamapps\\common\\ExampleUE5',
    executable: 'D:\\SteamLibrary\\steamapps\\common\\ExampleUE5\\Binaries\\Win64\\ExampleGame-Win64-Shipping.exe',
    projectName: 'ExampleGame',
    appId: '1086940',
    configRoots: ['C:\\Users\\demo\\AppData\\Local\\ExampleGame\\Saved\\Config\\WindowsNoEditor'],
    discoveredBy: ['steam'],
    evidence: ['Steam 清单 appmanifest_1086940.acf（AppID 1086940）', 'uproject: D:\\...\\ExampleGame.uproject', '引擎版本 5.3（来自 EngineAssociation）'],
    verifiedConfig: true,
    warnings: [],
  },
  {
    id: 'steam:374320',
    name: '示例 UE4 游戏（原型数据）',
    engine: 'unreal4',
    engineVersion: '4.27',
    installDir: 'D:\\SteamLibrary\\steamapps\\common\\ExampleUE4',
    executable: 'D:\\SteamLibrary\\steamapps\\common\\ExampleUE4\\Binaries\\Win64\\ExampleUE4Game-Win64-Shipping.exe',
    projectName: 'ExampleUE4Game',
    appId: '374320',
    configRoots: ['D:\\SteamLibrary\\steamapps\\common\\ExampleUE4\\ExampleUE4Game\\Saved\\Config\\WindowsNoEditor'],
    discoveredBy: ['steam'],
    evidence: ['Steam 清单 appmanifest_374320.acf（AppID 374320）', '引擎版本 4.27（来自 EngineAssociation）'],
    verifiedConfig: true,
    warnings: ['未找到 .uproject 之外的引擎版本证据。'],
  },
];

const hardware = {
  capturedAt: new Date().toISOString(),
  source: 'cim',
  cpu: { name: 'AMD Ryzen 7 7800X3D 8-Core Processor', cores: 8, logicalProcessors: 16, maxClockMhz: 4200 },
  gpus: [{ name: 'NVIDIA GeForce RTX 4070', vendor: 'NVIDIA', vramBytes: 12 * 1024 ** 3, driverVersion: '551.86' }],
  memory: { totalBytes: 32 * 1024 ** 3, availableBytes: 18.4 * 1024 ** 3 },
  os: { caption: 'Microsoft Windows 11 专业版', version: '10.0.22631', build: '22631', architecture: '64 位' },
  warnings: [],
};

const score = { gpu: 76, cpu: 78, vram: 78, memory: 82, overall: 77, confidence: 'high', notes: ['按型号 "RTX 4070" 归类为 76 分档。'] };

const values = {
  '/Script/Engine.GameUserSettings::sg.TextureQuality': '2',
  '/Script/Engine.GameUserSettings::sg.ShadowQuality': '3',
  '/Script/Engine.GameUserSettings::sg.PostProcessQuality': '3',
  '/Script/Engine.GameUserSettings::sg.EffectsQuality': '2',
  '/Script/Engine.GameUserSettings::sg.ViewDistanceQuality': '2',
  '/Script/Engine.GameUserSettings::sg.FoliageQuality': '3',
  '/Script/Engine.GameUserSettings::FrameRateLimit': '0.000000',
  '/Script/Engine.GameUserSettings::bUseVSync': 'False',
};

const operations = [
  {
    section: '/Script/Engine.GameUserSettings',
    key: 'sg.ShadowQuality',
    before: '3',
    after: '2',
    reason: '均衡预设将 阴影质量（sg.ShadowQuality）从 3 调整为 2（高档）；依据：显卡评分 76/100。',
  },
  {
    section: '/Script/Engine.GameUserSettings',
    key: 'sg.PostProcessQuality',
    before: '3',
    after: '2',
    reason: '均衡预设将 后处理质量（sg.PostProcessQuality）从 3 调整为 2（高档）；依据：显卡评分 76/100。',
  },
  {
    section: '/Script/Engine.GameUserSettings',
    key: 'sg.FoliageQuality',
    before: '3',
    after: '2',
    reason: '均衡预设将 植被质量（sg.FoliageQuality）从 3 调整为 2（高档）；依据：显卡评分 76/100。',
  },
];

const plan = {
  id: 'plan-3f1c9a24-7b6d-4d2e-9a51-2f0c8b7d6e10',
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
  originalHash: 'a3f1c9a247b6d4d2e9a512f0c8b7d6e10a3f1c9a247b6d4d2e9a512f0c8b7d6e1',
  expectedHash: 'b7d6e10a3f1c9a247b6d4d2e9a512f0c8b7d6e10a3f1c9a247b6d4d2e9a512f0',
  operationCount: operations.length,
};

const analysis = {
  gameId: games[0].id,
  hardware,
  score,
  bottleneck: {
    component: 'gpu',
    confidence: 'medium',
    summary: '显卡评分 76/100 是当前最低项，可能是主要限制。（NVIDIA GeForce RTX 4070）',
  },
  settingsMatches: [
    { setting: '阴影质量（sg.ShadowQuality）', current: '3', recommended: '2', verdict: 'above-hardware', note: '当前约 epic 档，均衡预设建议 high 档。' },
    { setting: '纹理质量（sg.TextureQuality）', current: '2', recommended: '2', verdict: 'matched', note: '当前约 high 档，均衡预设建议 high 档。' },
    { setting: '视距（sg.ViewDistanceQuality）', current: '2', recommended: '2', verdict: 'matched', note: '当前约 high 档，均衡预设建议 high 档。' },
  ],
  uncertainty: [
    '硬件型号识别置信度不足，评分是估算值。',
    '未运行性能基准测试，本工具不会预测具体 FPS 提升。',
    '不同游戏的参数实际效果不同，建议在游戏内验证后再保留修改。',
  ],
};

const logs = [
  {
    id: 'log-1',
    at: new Date(Date.now() - 5 * 60_000).toISOString(),
    action: 'preview',
    gameId: games[0].id,
    planId: plan.id,
    result: 'ok',
    message: '生成 均衡 预览，共 3 项修改。',
    backupPath: null,
    details: {},
  },
  {
    id: 'log-2',
    at: new Date(Date.now() - 40 * 60_000).toISOString(),
    action: 'analyze',
    gameId: games[0].id,
    planId: null,
    result: 'ok',
    message: '已分析 示例 UE5 游戏（原型数据）。',
    backupPath: null,
    details: {},
  },
];

const backups = [
  {
    id: 'backup-1',
    planId: plan.id,
    gameId: games[0].id,
    filePath: games[0].configRoots[0] + '\\GameUserSettings.ini',
    backupPath: 'C:\\Users\\demo\\AppData\\Local\\GameTuner\\backups\\GameUserSettings.ini.bak',
    sha256: plan.originalHash,
    sizeBytes: 2048,
    createdAt: new Date(Date.now() - 40 * 60_000).toISOString(),
  },
];

function profileFor(game) {
  return {
    game,
    configFile: { path: game.configRoots[0] + '\\GameUserSettings.ini', kind: 'GameUserSettings' },
    settings: { encoding: 'utf-8', values, document: {} },
    values,
    supported: [],
    whitelistStatus: {
      matched: true,
      verified: true,
      versionMatched: true,
      gameName: game.name,
      reason: '演示数据：白名单按已验证展示。',
    },
    warnings: game.warnings,
  };
}

function snapshot() {
  return {
    hardware,
    score,
    games,
    running: [],
    recentLogs: logs,
    backups,
    knowledge: { entries: 1, verified: 0, issues: 0 },
    dataDir: 'C:\\Users\\demo\\AppData\\Local\\GameTuner',
    generatedAt: new Date().toISOString(),
  };
}

function json(status, body) {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );
}

export function installMockApi() {
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
    if (!url.startsWith('/game-tuner/api')) return originalFetch(input, init);

    const path = url.slice('/game-tuner/api'.length).split('?')[0];
    const method = (init && init.method) || 'GET';

    if (path === '' || path === '/health') return json(200, { ok: true, plugin: 'game-tuner', demo: true });
    if (path === '/snapshot') return json(200, snapshot());
    if (path === '/games') return json(200, { games, lastScan: new Date().toISOString() });
    if (path === '/scan') return json(200, { games, scannedAt: new Date().toISOString(), sources: ['steam'], warnings: [] });
    if (path === '/hardware/refresh') return json(200, { hardware, score });
    if (path === '/logs') return json(200, { entries: logs });
    if (path === '/backups') return json(200, { backups });
    if (path === '/plans') return json(200, { plans: [plan] });
    if (path === '/knowledge') {
      return json(200, {
        entries: [
          {
            id: 'example-ue5-game',
            name: 'Example UE5 Game（模板，未验证）',
            engine: 'unreal5',
            engineVersions: ['5.3'],
            verified: false,
            verifiedAt: null,
            settings: ['sg.TextureQuality', 'sg.ShadowQuality', 'FrameRateLimit'],
            notes: '模板条目：用于演示白名单格式。',
          },
        ],
      });
    }

    const discoveryMatch = /^\/games\/([^/]+)\/discover$/.exec(path);
    if (discoveryMatch && method === 'POST') {
      const game = games.find((entry) => entry.id === decodeURIComponent(discoveryMatch[1])) || games[0];
      const jobId = 'job-demo-1';
      mockJobs[jobId] = {
        jobId,
        gameId: game.id,
        status: 'done',
        result: {
          gameId: game.id,
          runId: 'run-demo-1',
          usedAgent: true,
          degraded: false,
          durationMs: 3200,
          verifiedPath: null,
          notes: ['本地候选 1 个（分数 87）。', 'Agent 提交 1 个假设，通过本地验证。'],
          candidates: [
            {
              path: game.configRoots[0] + '\\GameUserSettings.ini',
              confidence: 87,
              grade: 'high',
              source: 'local-probe',
              verified: false,
              modifiedAt: new Date().toISOString(),
              evidence: ['标准 Saved/Config 布局', '包含 sg.* 画质键', '最近 7 天内有写入', '位于项目目录下'],
            },
          ],
        },
      };
      return json(202, { jobId, status: 'running', allowWeb: true });
    }

    const jobMatch = /^\/discover-jobs\/([^/]+)$/.exec(path);
    if (jobMatch) {
      return json(200, mockJobs[decodeURIComponent(jobMatch[1])] || { status: 'error', error: 'not found' });
    }

    const configPathsMatch = /^\/games\/([^/]+)\/config-paths$/.exec(path);
    if (configPathsMatch) {
      return json(200, { candidates: [], verifiedPath: null, updatedAt: null });
    }

    const confirmMatch = /^\/games\/([^/]+)\/config-paths\/confirm$/.exec(path);
    if (confirmMatch && method === 'POST') {
      return json(200, {
        ok: true,
        reason: null,
        candidate: {
          path: games[0].configRoots[0] + '\\GameUserSettings.ini',
          confidence: 87,
          grade: 'high',
          source: 'manual',
          verified: true,
          evidence: ['用户确认'],
        },
        record: { candidates: [], verifiedPath: games[0].configRoots[0] + '\\GameUserSettings.ini' },
      });
    }

    const match = /^\/games\/([^/]+)\/(profile|analysis|preview)$/.exec(path);
    if (match) {
      const game = games.find((entry) => entry.id === decodeURIComponent(match[1])) || games[0];
      if (match[2] === 'profile') return json(200, profileFor(game));
      if (match[2] === 'analysis') return json(200, { ...analysis, gameId: game.id });
      if (match[2] === 'preview' && method === 'POST') {
        return json(200, {
          game,
          preset: 'balanced',
          configFile: { path: game.configRoots[0] + '\\GameUserSettings.ini', kind: 'GameUserSettings' },
          writeAllowed: true,
          refusal: null,
          operations,
          skipped: [],
          warnings: ['演示数据：真实环境中的写入需要真机验证过的白名单与 DSH 审批。'],
          plan,
          analysis,
        });
      }
    }

    return json(404, { ok: false, error: 'mock: unknown endpoint ' + path });
  };
}
