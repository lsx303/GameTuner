/**
 * Probe: drive the DSH SDK runtime over JSON-RPC (newline-delimited).
 *
 * Launches the shipped `sdk` profile through the installed DSH CLI, performs
 * the initialize handshake, queues one prompt, prints notifications until the
 * agent goes idle (or a timeout), then shuts down.
 *
 * Run: node scripts/sdk-probe.mjs "Say OK"
 * Requires DEEPSEEK_API_KEY (or GAME_TUNER_LLM_API_KEY) in the environment.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const installDir = process.env.DSH_INSTALL_DIR;
const nodeExe = process.env.DSH_NODE_EXECUTABLE;
const dshHome =
  process.env.GAME_TUNER_DSH_HOME ?? process.env.DSH_HOME ?? path.join(process.env.USERPROFILE ?? '', '.dsh');

if (!installDir || !nodeExe) {
  console.error('DSH_INSTALL_DIR / DSH_NODE_EXECUTABLE are not set');
  process.exit(2);
}

const bin = path.join(installDir, 'lib', 'bin.js');
const profile = process.env.SDK_PROFILE ?? 'sdk';
const apiKey = process.env.GAME_TUNER_LLM_API_KEY ?? process.env.DEEPSEEK_API_KEY ?? '';
if (!apiKey) {
  console.error('missing DEEPSEEK_API_KEY / GAME_TUNER_LLM_API_KEY');
  process.exit(2);
}

const child = spawn(nodeExe, [bin, '--profile', profile], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    DSH_HOME: dshHome,
    DEEPSEEK_API_KEY: apiKey,
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});

child.stderr.on('data', (chunk) => {
  const text = chunk.toString('utf8').trimEnd();
  if (text) console.error(`[stderr] ${text}`);
});

let nextId = 1;
const pending = new Map();

function send(method, params) {
  const id = nextId++;
  const frame = { jsonrpc: '2.0', id, method, params };
  child.stdin.write(`${JSON.stringify(frame)}\n`);
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => pending.delete(id), 120_000);
  });
}

function respond(id, result) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

let buffer = '';
child.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      console.error(`[bad frame] ${line.slice(0, 200)}`);
      continue;
    }
    if (frame.id !== undefined && frame.method) {
      // Server-to-client request (approval / user question).
      console.error(`[server request] ${frame.method} ${JSON.stringify(frame.params).slice(0, 300)}`);
      if (frame.method === 'approval/request') {
        respond(frame.id, { outcome: 'rejected' });
      } else if (frame.method === 'user-question/ask') {
        respond(frame.id, { cancelled: true });
      } else {
        respond(frame.id, {});
      }
      continue;
    }
    if (frame.id !== undefined) {
      const waiter = pending.get(frame.id);
      if (waiter) {
        pending.delete(frame.id);
        if (frame.error) waiter.reject(new Error(JSON.stringify(frame.error)));
        else waiter.resolve(frame.result);
      }
      continue;
    }
    if (frame.method === 'session.event') {
      const event = frame.params?.event ?? {};
      const type = event.type ?? 'unknown';
      if (type === 'assistant/message' || type === 'assistant/chunk' || type === 'turn/end') {
        console.log(`[event] ${type} ${JSON.stringify(event).slice(0, 400)}`);
      }
      continue;
    }
    if (frame.method === 'session.status') {
      console.log(`[status] ${JSON.stringify(frame.params)}`);
      if (frame.params?.status === 'idle') finish();
      continue;
    }
    if (frame.method === 'session.query.completed') {
      console.log(`[completed] ${JSON.stringify(frame.params).slice(0, 300)}`);
      finish();
      continue;
    }
  }
});

let finished = false;
async function finish() {
  if (finished) return;
  finished = true;
  try {
    await send('shutdown', {});
  } catch {
    /* ignore */
  }
  setTimeout(() => child.kill(), 500);
}

(async () => {
  const init = await send('initialize', {
    cwd: process.cwd(),
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    approvalRequests: true,
    capabilities: { userQuestions: true },
    maxTokens: 256,
  });
  console.log(`[initialized] ${JSON.stringify(init).slice(0, 300)}`);

  const sessionId = `probe-${Date.now()}`;
  const prompt = process.argv[2] ?? '回答两个字：收到';
  const receipt = await send('session/query', {
    sessionId,
    contentBlocks: [{ type: 'text', text: prompt }],
  });
  console.log(`[queued] ${JSON.stringify(receipt)}`);

  setTimeout(() => {
    console.log('[timeout] no idle within 60s');
    finish();
  }, 60_000).unref();
})().catch((error) => {
  console.error(`[fatal] ${error.message}`);
  child.kill();
  process.exitCode = 1;
});

child.on('exit', (code) => {
  console.log(`[exit] ${code}`);
});
