// Serves the composed ../dist through the real ../worker.js with `wrangler dev` (local workerd),
// for the Playwright tests. Usage: node tests/e2e/serve-dist.mjs [--port 8787]
//
// The root wrangler.jsonc carries production-only settings that local dev does not need: the
// arena.dualmindlab.tech route and the Flagship binding. This writes a copy without them to
// tests/.tmp/wrangler.e2e.json; everything else (main, assets, run_worker_first, compatibility
// date) is taken from the real config, so the tests exercise the deployed setup.
//
// A fake backend on the next port answers /api/* for the proxy tests: it echoes the method, path
// and headers it received, and adds the headers the Worker must strip (BACKEND_URL points at it).
// The public leaderboard (GET /api/v2/leaderboard) answers with a recorded response instead
// (tests/fixtures/api/leaderboard-v2.board.json), so the landing page shows real data in the
// tests, the screenshots and Lighthouse. Shared threads (GET /api/threads/<id> and /messages)
// come from tests/fixtures/api/share-threads.json. Tests that need a failure mock it with
// page.route().
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '../..');
const repoRoot = path.resolve(webDir, '..');
const portFlag = process.argv.indexOf('--port');
const port = portFlag > -1 ? process.argv[portFlag + 1] : '8787';

/** JSONC to JSON: drops // and block comments outside strings, and trailing commas. */
function stripJsonc(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    if (inString) {
      out += char;
      if (char === '\\') {
        out += next ?? '';
        i += 1;
      } else if (char === '"') {
        inString = false;
      }
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (char === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
    } else {
      out += char;
    }
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

const config = JSON.parse(stripJsonc(readFileSync(path.join(repoRoot, 'wrangler.jsonc'), 'utf8')));
delete config.routes;
delete config.flagship;
delete config.observability;
config.main = path.join(repoRoot, config.main);
config.assets = { ...config.assets, directory: path.join(repoRoot, config.assets.directory) };

if (!existsSync(path.join(config.assets.directory, 'design', 'index.html'))) {
  console.error(
    'serve-dist: dist/design/index.html is missing. Run `node build.js` at the repo root first.',
  );
  process.exit(1);
}

const leaderboard = readFileSync(
  path.join(webDir, 'tests', 'fixtures', 'api', 'leaderboard-v2.board.json'),
);
// The v1 route, kept for the web client's one-release fallback.
const leaderboardV1 = readFileSync(
  path.join(webDir, 'tests', 'fixtures', 'api', 'model-stats.board.recorded.json'),
);
// Shared threads (slice S11), answered like the API answers a visitor without a token: public and
// unlisted threads by id, 401 for the private one, 404 for anything else.
const shared = JSON.parse(
  readFileSync(path.join(webDir, 'tests', 'fixtures', 'api', 'share-threads.json'), 'utf8'),
);

function sharedThread(request, response) {
  const match = /^\/api\/threads\/([^/?]+)(\/messages)?(?:\?|$)/.exec(request.url ?? '');
  if (!match || request.method !== 'GET') return false;
  const [, id, messages] = match;
  const entry = shared.threads[id];
  const reply = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  };
  if (id === shared.ids.private) {
    reply(401, { success: false, error: 'Authentication required', code: 'UNAUTHORIZED' });
  } else if (!entry) {
    reply(404, { success: false, error: 'Thread not found', code: 'NOT_FOUND' });
  } else {
    reply(200, messages ? { items: entry.messages } : entry.thread);
  }
  return true;
}

const backendPort = Number(port) + 1;
// Direct chat (POST /api/arena/chat/stream) as a real chunked Server-Sent Events stream, one
// word every 60 ms, so the e2e tests see the answer grow through the Worker proxy.
const STREAM_WORDS =
  'Direct mode streams this answer as it is written: **one word at a time**, from the e2e backend.'.split(
    ' ',
  );

function streamChat(request, response) {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
  });
  let index = 0;
  const timer = setInterval(() => {
    if (index < STREAM_WORDS.length) {
      const text = `${index === 0 ? '' : ' '}${STREAM_WORDS[index]}`;
      response.write(
        `data: ${JSON.stringify({ object: 'ai.stream.delta', delta: { type: 'text', text } })}\n\n`,
      );
      index += 1;
      return;
    }
    clearInterval(timer);
    const usage = {
      promptTokens: 9,
      completionTokens: STREAM_WORDS.length,
      totalTokens: 9 + STREAM_WORDS.length,
    };
    response.write(
      `data: ${JSON.stringify({ object: 'ai.stream.done', finishReason: 'stop', usage })}\n\n`,
    );
    response.end('data: [DONE]\n\n');
  }, 60);
  response.on('close', () => clearInterval(timer));
}

const backend = http.createServer((request, response) => {
  if (request.method === 'POST' && request.url?.startsWith('/api/arena/chat/stream')) {
    request.resume();
    streamChat(request, response);
    return;
  }
  if (sharedThread(request, response)) return;
  if (request.method === 'GET' && request.url?.startsWith('/api/v2/leaderboard')) {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    response.end(leaderboard);
    return;
  }
  // The crowd board (backend leaderboard v2) is off, like on the live API until its flag is on:
  // the app must fall back to the classic board above.
  if (request.method === 'GET' && request.url?.startsWith('/api/leaderboard')) {
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ success: false, error: 'Not found', code: 'FEATURE_DISABLED' }));
    return;
  }
  if (request.method === 'GET' && request.url?.startsWith('/api/arena/model-stats')) {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    response.end(leaderboardV1);
    return;
  }
  response.writeHead(200, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'x-dualmind-proxy-backend': 'should-be-stripped',
  });
  response.end(
    JSON.stringify({ method: request.method, path: request.url, headers: request.headers }),
  );
});
backend.listen(backendPort, '127.0.0.1');
// FORCE_WAITLIST=true turns the waitlist gate back on for these suites (the production default is
// off since the Arena opened), so the gate and the preview-cookie bypass stay covered in workerd.
config.vars = {
  ...(config.vars ?? {}),
  BACKEND_URL: `http://127.0.0.1:${backendPort}`,
  FORCE_WAITLIST: 'true',
};

const tmpDir = path.join(webDir, 'tests', '.tmp');
mkdirSync(tmpDir, { recursive: true });
const configPath = path.join(tmpDir, 'wrangler.e2e.json');
writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

const wrangler = path.join(webDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const child = spawn(
  process.execPath,
  [
    wrangler,
    'dev',
    '--config',
    configPath,
    '--port',
    String(port),
    '--ip',
    '127.0.0.1',
    '--persist-to',
    path.join(tmpDir, 'state'),
  ],
  { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', code => {
  backend.close();
  process.exit(code ?? 0);
});
