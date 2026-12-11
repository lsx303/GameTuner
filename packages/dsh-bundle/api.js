/**
 * Read-only HTTP API for the Game Tuner Web UI.
 *
 * Deliberately exposes no write route: applying a patch and restoring a backup
 * are tool calls, so they always pass through DSH's approval pipeline. The UI
 * links to that flow instead of providing a silent write button.
 */

import { randomUUID } from 'node:crypto';
import { scoreHardware } from '@game-tuner/core';

const PREFIX = '/game-tuner/api';

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, status, message, extra) {
  sendJson(res, status, { ok: false, error: message, ...(extra ?? {}) });
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('请求体过大。');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('请求体不是合法 JSON。');
  }
}

function segmentAfter(pathname) {
  const rest = pathname.slice(PREFIX.length);
  return rest.startsWith('/') ? rest.slice(1) : rest;
}

/**
 * Build the node:http handler.
 * @param {import('@game-tuner/core').GameTunerService} service
 */
export function createApiHandler(service) {
  const jobs = new Map();

  function startDiscovery(gameId, allowWeb, forceAgent, webFirst) {
    const jobId = `job-${randomUUID()}`;
    const record = {
      jobId,
      gameId,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      result: null,
      error: null,
    };
    jobs.set(jobId, record);
    if (jobs.size > 20) {
      const oldest = jobs.keys().next().value;
      if (oldest !== undefined) jobs.delete(oldest);
    }
    service
      .discoverConfig(gameId, { allowWeb, forceAgent, webFirst })
      .then((result) => {
        record.status = 'done';
        record.result = result;
        record.finishedAt = new Date().toISOString();
      })
      .catch((error) => {
        record.status = 'error';
        record.error = error instanceof Error ? error.message : String(error);
        record.finishedAt = new Date().toISOString();
      });
    return jobId;
  }

  return async function handler(req, res) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendError(res, 400, '非法的请求路径。');
      return;
    }
    if (!url.pathname.startsWith(PREFIX)) {
      sendJson(res, 404, { ok: false, error: 'not found' });
      return;
    }

    const route = segmentAfter(url.pathname);
    const method = req.method ?? 'GET';

    try {
      if (method === 'OPTIONS') {
        res.writeHead(204, { allow: 'GET, POST, DELETE, OPTIONS' });
        res.end();
        return;
      }

      if (method === 'GET' && (route === '' || route === 'health')) {
        sendJson(res, 200, { ok: true, plugin: 'game-tuner', dataDir: service.dataDir });
        return;
      }

      if (method === 'GET' && route === 'snapshot') {
        sendJson(res, 200, await service.snapshot());
        return;
      }

      if (method === 'GET' && route === 'games') {
        const games = await service.listGames();
        sendJson(res, 200, { games, lastScan: service.lastScan });
        return;
      }

      if (method === 'POST' && route === 'games/manual') {
        const body = await readJsonBody(req);
        if (typeof body.installDir !== 'string' || body.installDir.trim() === '') {
          sendError(res, 400, '缺少 installDir。');
          return;
        }
        const game = await service.addManualGame({
          name: typeof body.name === 'string' ? body.name : undefined,
          installDir: body.installDir,
          executable: typeof body.executable === 'string' ? body.executable : undefined,
          configDir: typeof body.configDir === 'string' ? body.configDir : undefined,
        });
        sendJson(res, 200, { ok: true, game });
        return;
      }

      const manualMatch = /^games\/manual\/([^/]+)$/.exec(route);
      if (manualMatch && method === 'DELETE') {
        await service.removeManualGame(decodeURIComponent(manualMatch[1]));
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && route === 'scan') {
        sendJson(res, 200, await service.scanInstalledGames({ refresh: true }));
        return;
      }

      if (method === 'POST' && route === 'hardware/refresh') {
        const hardware = await service.refreshHardware();
        sendJson(res, 200, { hardware, score: scoreOf(hardware) });
        return;
      }

      if (method === 'GET' && route === 'logs') {
        const limit = Number(url.searchParams.get('limit') ?? '50');
        sendJson(res, 200, { entries: await service.listLogs(Number.isFinite(limit) ? limit : 50) });
        return;
      }

      if (method === 'GET' && route === 'backups') {
        sendJson(res, 200, { backups: await service.listBackups() });
        return;
      }

      if (method === 'GET' && route === 'plans') {
        sendJson(res, 200, { plans: await service.listPlans(20) });
        return;
      }

      if (method === 'GET' && route === 'knowledge') {
        const entries = service.knowledgeEntries.map((entry) => ({
          id: entry.id,
          name: entry.gameName,
          engine: entry.engine,
          engineVersions: entry.engineVersions,
          verified: entry.verified,
          verifiedAt: entry.verifiedAt,
          settings: entry.settings.map((setting) => `${setting.key}`),
          notes: entry.notes,
        }));
        sendJson(res, 200, { entries });
        return;
      }

      const jobMatch = /^discover-jobs\/([^/]+)$/.exec(route);
      if (jobMatch && method === 'GET') {
        const job = jobs.get(decodeURIComponent(jobMatch[1]));
        if (!job) {
          sendError(res, 404, '找不到该发现任务。');
          return;
        }
        sendJson(res, 200, job);
        return;
      }

      const runMatch = /^agent-runs\/([^/]+)$/.exec(route);
      if (runMatch && method === 'GET') {
        const run = await service.getAgentRun(decodeURIComponent(runMatch[1]));
        if (!run) {
          sendError(res, 404, '找不到该 Agent 运行记录。');
          return;
        }
        sendJson(res, 200, run);
        return;
      }

      const configPathsMatch = /^games\/([^/]+)\/config-paths$/.exec(route);
      if (configPathsMatch && method === 'GET') {
        const gameId = decodeURIComponent(configPathsMatch[1]);
        const record = await service.getConfigPaths(gameId);
        sendJson(res, 200, record ?? { candidates: [], verifiedPath: null, updatedAt: null });
        return;
      }

      const confirmMatch = /^games\/([^/]+)\/config-paths\/confirm$/.exec(route);
      if (confirmMatch && method === 'POST') {
        const gameId = decodeURIComponent(confirmMatch[1]);
        const body = await readJsonBody(req);
        if (typeof body.path !== 'string' || body.path.trim() === '') {
          sendError(res, 400, '缺少 path。');
          return;
        }
        const result = await service.confirmConfigPath(
          gameId,
          body.path,
          typeof body.note === 'string' ? body.note : undefined,
        );
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      const discoverMatch = /^games\/([^/]+)\/discover$/.exec(route);
      if (discoverMatch && method === 'POST') {
        const gameId = decodeURIComponent(discoverMatch[1]);
        const body = await readJsonBody(req);
        const allowWeb = body.allowWeb !== false;
        const forceAgent = body.forceAgent === true;
        const webFirst = body.webFirst === true;
        const jobId = startDiscovery(gameId, allowWeb, forceAgent, webFirst);
        sendJson(res, 202, { jobId, status: 'running', allowWeb, forceAgent, webFirst });
        return;
      }

      const match = /^games\/([^/]+)\/(profile|analysis|preview)$/.exec(route);
      if (match) {
        const gameId = decodeURIComponent(match[1]);
        const action = match[2];

        if (action === 'profile' && method === 'GET') {
          sendJson(res, 200, await service.readProfile(gameId));
          return;
        }
        if (action === 'analysis' && method === 'GET') {
          sendJson(res, 200, await service.analyze(gameId));
          return;
        }
        if (action === 'preview' && method === 'POST') {
          const body = await readJsonBody(req);
          const preset = typeof body.preset === 'string' ? body.preset : 'balanced';
          if (!['performance', 'balanced', 'quality'].includes(preset)) {
            sendError(res, 400, `未知预设：${preset}`);
            return;
          }
          sendJson(res, 200, await service.previewPatch(gameId, preset));
          return;
        }
      }

      if (route === 'apply' || route === 'restore') {
        sendJson(res, 405, {
          ok: false,
          error:
            '写入接口未开放。请让助手调用 game_apply_patch / game_restore_backup，以便通过 DSH 的审批流程。',
        });
        return;
      }

      sendError(res, 404, `未知接口：${route}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = error && typeof error === 'object' && 'code' in error && error.code === 'GAME_NOT_FOUND' ? 404 : 500;
      sendError(res, status, message);
    }
  };
}

/** Score helper kept local so the API carries no extra imports. */
function scoreOf(hardware) {
  try {
    return scoreHardware(hardware);
  } catch {
    return null;
  }
}
