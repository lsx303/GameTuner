/**
 * Game Tuner desktop app server (route 2A).
 *
 * No DSH process: panel API, chat agent, tool execution and approvals all run
 * in this Node process. The chat model is any OpenAI-compatible endpoint.
 */
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  GameTunerService,
  OpenAICompatibleProvider,
  createPublicWebPort,
} from '@game-tuner/core';
import { createApiHandler } from '../../packages/dsh-bundle/api.js';
import { LocalChatAgent } from './chat-agent.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = here;
const repoRoot = path.resolve(here, '..', '..');
const distDir = path.join(appRoot, 'dist');
const port = Number(process.env.GAME_TUNER_APP_PORT ?? 47831);
const dataDir =
  process.env.GAME_TUNER_DATA_DIR ??
  path.join(process.env.LOCALAPPDATA ?? repoRoot, 'GameTuner');
const chatDir = path.join(dataDir, 'chat');
const settingsPath = path.join(dataDir, 'settings.json');

async function loadSettings() {
  try {
    const raw = await fs.readFile(settingsPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function saveSettings(next) {
  await fs.mkdir(dataDir, { recursive: true });
  const temp = `${settingsPath}.tmp`;
  await fs.writeFile(temp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, settingsPath);
}

/** Read a persisted user environment variable (setx) on Windows. */
function userEnv(name) {
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', name], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const match = /REG_(?:SZ|EXPAND_SZ)\s+(.+)\s*$/m.exec(out);
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

let settings = await loadSettings();

const envApiKey = (
  process.env.GAME_TUNER_LLM_API_KEY ||
  process.env.DEEPSEEK_API_KEY ||
  userEnv('GAME_TUNER_LLM_API_KEY') ||
  userEnv('DEEPSEEK_API_KEY') ||
  ''
).trim();
const envModel = (
  process.env.GAME_TUNER_LLM_MODEL ||
  userEnv('GAME_TUNER_LLM_MODEL') ||
  'deepseek-chat'
).trim();
const envBaseUrl = (
  process.env.GAME_TUNER_LLM_BASE_URL ||
  userEnv('GAME_TUNER_LLM_BASE_URL') ||
  'https://api.deepseek.com/v1'
).trim();

let apiKey = (typeof settings.apiKey === 'string' && settings.apiKey.trim()) || envApiKey;
let model = (typeof settings.model === 'string' && settings.model.trim()) || envModel;
let baseUrl = (typeof settings.baseUrl === 'string' && settings.baseUrl.trim()) || envBaseUrl;
let provider = apiKey
  ? new OpenAICompatibleProvider({ apiKey, baseUrl, model, timeoutMs: 120_000 })
  : null;

function maskKey(value) {
  if (!value) return '';
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 3)}…${value.slice(-4)}`;
}

const service = new GameTunerService({
  knowledgeDir: path.join(repoRoot, 'knowledge', 'games'),
  web: createPublicWebPort(),
  // The panel's confirm dialogs and the chat approval cards are the user gate.
  approval: {
    request: async () => ({ status: 'approved', detail: '画质助手界面内已确认。' }),
  },
});
await service.init();
const panelApi = createApiHandler(service);

const entries = [];
let nextEntryId = 1;
const sseClients = new Set();

function scheduleSaveTranscript() {
  clearTimeout(scheduleSaveTranscript.timer);
  scheduleSaveTranscript.timer = setTimeout(async () => {
    try {
      await fs.mkdir(chatDir, { recursive: true });
      const temp = path.join(chatDir, 'entries.json.tmp');
      await fs.writeFile(temp, JSON.stringify(entries.slice(-200), null, 2), 'utf8');
      await fs.rename(temp, path.join(chatDir, 'entries.json'));
    } catch {
      /* transcript persistence is best-effort */
    }
  }, 300);
  scheduleSaveTranscript.timer.unref?.();
}

function push(entry) {
  const record = { id: nextEntryId++, at: new Date().toISOString(), ...entry };
  entries.push(record);
  if (entries.length > 500) entries.shift();
  const frame = `data: ${JSON.stringify(record)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
  scheduleSaveTranscript();
  return record;
}

async function loadTranscript() {
  try {
    const raw = await fs.readFile(path.join(chatDir, 'entries.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      entries.push(...parsed);
      nextEntryId = Math.max(0, ...parsed.map((entry) => Number(entry.id) || 0)) + 1;
    }
  } catch {
    /* first run */
  }
}
await loadTranscript();

const agent = new LocalChatAgent({
  service,
  provider,
  model,
  onEntry: push,
  historyPath: path.join(chatDir, 'history.json'),
});
await agent.load();

function applyModelConfig(next) {
  settings = next;
  apiKey = (typeof next.apiKey === 'string' && next.apiKey.trim()) || envApiKey;
  model = (typeof next.model === 'string' && next.model.trim()) || envModel;
  baseUrl = (typeof next.baseUrl === 'string' && next.baseUrl.trim()) || envBaseUrl;
  provider = apiKey
    ? new OpenAICompatibleProvider({ apiKey, baseUrl, model, timeoutMs: 120_000 })
    : null;
  agent.provider = provider;
  agent.model = model;
}

function settingsView() {
  return {
    hasKey: apiKey !== '',
    apiKeyMasked: maskKey(apiKey),
    source: settings.apiKey ? 'app' : apiKey ? 'env' : 'none',
    baseUrl,
    model,
  };
}

const sessionId = `app-${randomUUID()}`;

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

async function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const target = path.resolve(distDir, relative);
  if (!target.startsWith(distDir)) {
    res.writeHead(403);
    res.end();
    return;
  }
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error('not a file');
    res.writeHead(200, { 'content-type': MIME[path.extname(target)] ?? 'application/octet-stream' });
    createReadStream(target).pipe(res);
  } catch {
    try {
      const index = await fs.readFile(path.join(distDir, 'index.html'));
      res.writeHead(200, { 'content-type': MIME['.html'] });
      res.end(index);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('UI 尚未构建：运行 pnpm --filter @game-tuner/app build');
    }
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
  const pathname = url.pathname;

  try {
    if (pathname.startsWith('/game-tuner/api')) {
      await panelApi(req, res);
      return;
    }

    if (pathname === '/api/status' && req.method === 'GET') {
      json(res, 200, {
        ready: agent.ready,
        model,
        provider: 'openai-compatible',
        baseUrl,
        hasKey: apiKey !== '',
        keySource: settings.apiKey ? 'app' : apiKey ? 'env' : 'none',
        sessionId,
        offlineReady: true,
        runtime: process.execPath,
      });
      return;
    }

    if (pathname === '/api/chat' && req.method === 'POST') {
      const body = await readBody(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) {
        json(res, 400, { error: '消息为空。' });
        return;
      }
      if (!provider) {
        json(res, 409, {
          error: '未配置模型 Key（GAME_TUNER_LLM_API_KEY / DEEPSEEK_API_KEY）。',
        });
        return;
      }
      agent.send(text).catch((error) => {
        push({ kind: 'notice', text: `对话失败：${error.message}` });
      });
      json(res, 200, { ok: true, sessionId });
      return;
    }

    if (pathname === '/api/transcript' && req.method === 'GET') {
      const after = Number(url.searchParams.get('after') ?? '0');
      json(res, 200, { entries: entries.filter((entry) => entry.id > after) });
      return;
    }

    if (pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      const after = Number(url.searchParams.get('after') ?? '0');
      for (const entry of entries.filter((item) => item.id > after)) {
        res.write(`data: ${JSON.stringify(entry)}\n\n`);
      }
      sseClients.add(res);
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 20_000);
      req.on('close', () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
      });
      return;
    }

    if (pathname === '/api/approval' && req.method === 'POST') {
      const body = await readBody(req);
      const approvalId = body.approvalId;
      const outcome = body.outcome;
      if (!['allowed-once', 'rejected', 'cancelled'].includes(outcome)) {
        json(res, 400, { error: 'outcome 必须是 allowed-once / rejected / cancelled。' });
        return;
      }
      const ok = agent.answerApproval(approvalId, outcome);
      json(res, ok ? 200 : 404, { ok });
      return;
    }

    if (pathname === '/api/reset' && req.method === 'POST') {
      entries.length = 0;
      nextEntryId = 1;
      agent.reset();
      push({ kind: 'notice', text: '会话记录已清空。' });
      json(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/settings' && req.method === 'GET') {
      json(res, 200, settingsView());
      return;
    }

    if (pathname === '/api/settings' && req.method === 'POST') {
      const body = await readBody(req);
      const next = { ...settings };

      if (body.clearKey === true) delete next.apiKey;
      if (typeof body.apiKey === 'string' && body.apiKey.trim() !== '') {
        next.apiKey = body.apiKey.trim();
      }
      if (typeof body.baseUrl === 'string' && body.baseUrl.trim() !== '') {
        const value = body.baseUrl.trim();
        if (!/^https?:\/\//i.test(value)) {
          json(res, 400, { error: 'Base URL 必须以 http:// 或 https:// 开头。' });
          return;
        }
        next.baseUrl = value;
      }
      if (typeof body.model === 'string' && body.model.trim() !== '') {
        next.model = body.model.trim();
      }

      await saveSettings(next);
      applyModelConfig(next);
      push({ kind: 'notice', text: '模型设置已保存并生效。' });
      json(res, 200, settingsView());
      return;
    }

    if (pathname === '/api/settings/test' && req.method === 'POST') {
      const body = await readBody(req);
      const key = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : apiKey;
      const url = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : baseUrl;
      const name = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : model;
      if (!key) {
        json(res, 400, { error: '还没有填写 API Key。' });
        return;
      }
      try {
        const probe = new OpenAICompatibleProvider({ apiKey: key, baseUrl: url, model: name, timeoutMs: 30_000 });
        const reply = await probe.complete({
          messages: [{ role: 'user', content: '只回复两个字母：OK' }],
          maxTokens: 8,
        });
        json(res, 200, { ok: true, model: name, reply: (reply.content ?? '').slice(0, 80) });
      } catch (error) {
        json(res, 400, { error: `连接失败：${error.message}` });
      }
      return;
    }

    if (pathname === '/api/learning' && req.method === 'GET') {
      const gameId = url.searchParams.get('gameId') ?? '';
      if (!gameId) {
        json(res, 400, { error: '缺少 gameId。' });
        return;
      }
      const learning = await service.getLearning(gameId);
      json(res, 200, learning ?? { gameId, configPath: null, baseline: null, keys: {}, trials: [] });
      return;
    }

    if (pathname === '/api/learn' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.gameId !== 'string') {
        json(res, 400, { error: '缺少 gameId。' });
        return;
      }
      if (body.action === 'snapshot') {
        const result = await service.learnSnapshot(body.gameId);
        json(res, 200, { ok: true, hash: result.hash, keys: result.valuesCount, at: result.at });
        return;
      }
      if (body.action === 'diff') {
        const result = await service.learnDiff(body.gameId);
        json(res, 200, { ok: true, ...result });
        return;
      }
      json(res, 400, { error: 'action 必须是 snapshot 或 diff。' });
      return;
    }

    if (pathname === '/api/trial/preview' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.gameId !== 'string') {
        json(res, 400, { error: '缺少 gameId。' });
        return;
      }
      const result = await service.previewTrial(body.gameId, {
        preset: body.preset,
        changes: body.changes,
      });
      json(res, 200, result);
      return;
    }

    if (pathname === '/api/trial/apply' && req.method === 'POST') {
      const body = await readBody(req);
      if (body.confirm !== true) {
        json(res, 400, { error: '需要 confirm: true（窗口内确认）。' });
        return;
      }
      if (typeof body.planId !== 'string' || body.planId === '') {
        json(res, 400, { error: '缺少 planId。' });
        return;
      }
      const result = await service.applyTrial(body.planId);
      json(res, result.result.ok ? 200 : 400, result);
      return;
    }

    if (pathname === '/api/trial/verify' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.gameId !== 'string') {
        json(res, 400, { error: '缺少 gameId。' });
        return;
      }
      const result = await service.verifyTrial(body.gameId, body.trialId);
      json(res, 200, result);
      return;
    }

    if (pathname === '/api/trial/rollback' && req.method === 'POST') {
      const body = await readBody(req);
      if (body.confirm !== true) {
        json(res, 400, { error: '需要 confirm: true（窗口内确认）。' });
        return;
      }
      const result = await service.rollbackTrial(body.gameId, body.trialId);
      json(res, result.ok ? 200 : 400, result);
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      await serveStatic(req, res, pathname);
      return;
    }

    json(res, 404, { error: 'not found' });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) json(res, 500, { error: error.message });
    else res.end();
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Game Tuner app: http://127.0.0.1:${port}`);
});

async function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
