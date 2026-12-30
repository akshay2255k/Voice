'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT_DIR, '.env.local');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

const BLOCKED_SEGMENTS = new Set([
  '.env',
  '.env.local',
  '.env.example',
  '.git',
  '.vercel',
  '_old_backup',
  'scripts',
  'api',
  'local_backend'
]);

function loadEnvLocal() {
  if (!fs.existsSync(ENV_FILE)) {
    return;
  }
  const content = fs.readFileSync(ENV_FILE, 'utf8');
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = cleaned.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = cleaned.slice(0, eqIndex).trim();
    if (!key) continue;

    let value = cleaned.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function isBlockedPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (_) {
    return true;
  }

  const normalized = path.posix.normalize(decoded.replace(/\\/g, '/'));
  const segments = normalized
    .split('/')
    .filter(Boolean)
    .map((s) => s.toLowerCase());

  for (const seg of segments) {
    if (BLOCKED_SEGMENTS.has(seg) || seg.startsWith('.env.')) {
      return true;
    }
  }
  return false;
}

function enhanceResponse(res) {
  res.status = function status(code) {
    res.statusCode = code;
    return res;
  };

  res.json = function json(obj) {
    if (!res.headersSent && !res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    const body = JSON.stringify(obj);
    res.end(body);
    return res;
  };

  res.send = function send(data) {
    if (Buffer.isBuffer(data)) {
      if (!res.headersSent && !res.getHeader('Content-Type')) {
        res.setHeader('Content-Type', 'application/octet-stream');
      }
      res.end(data);
      return res;
    }
    if (data && typeof data === 'object') {
      return res.json(data);
    }
    if (data === undefined || data === null) {
      res.end();
      return res;
    }
    res.end(String(data));
    return res;
  };

  return res;
}

function parseJsonBodyIfApplicable(req) {
  return new Promise((resolve) => {
    const method = (req.method || 'GET').toUpperCase();
    if (!['POST', 'PUT', 'PATCH'].includes(method)) {
      return resolve();
    }

    const chunks = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        req.body = {};
        return resolve();
      }
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (ct.includes('application/json')) {
        try {
          req.body = JSON.parse(raw);
        } catch (_) {
          req.body = raw;
        }
      } else {
        try {
          req.body = JSON.parse(raw);
        } catch (_) {
          req.body = raw;
        }
      }
      resolve();
    });
    req.on('error', () => resolve());
  });
}

function resolveHandler(mod) {
  if (typeof mod === 'function') return mod;
  if (mod && typeof mod.default === 'function') return mod.default;
  return null;
}

async function handleApiRoute(routeName, req, res, parsedUrl) {
  const filePath = path.join(ROOT_DIR, 'api', `${routeName}.js`);
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: `API route /api/${routeName} not found.` });
    return;
  }

  req.query = {};
  for (const [k, v] of parsedUrl.searchParams.entries()) {
    req.query[k] = v;
  }

  await parseJsonBodyIfApplicable(req);

  try {
    const mod = require(filePath);
    const handler = resolveHandler(mod);
    if (!handler) {
      res.status(500).json({ error: `Invalid handler export in api/${routeName}.js` });
      return;
    }
    await handler(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        error: 'Local dev server error executing API handler.',
        details: err && err.message ? err.message : String(err)
      });
    }
  }
}

function handleStatic(req, res, pathname) {
  if (isBlockedPath(pathname)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('403 Forbidden');
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (_) {
    res.statusCode = 400;
    res.end('400 Bad Request');
    return;
  }

  const relativePath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const fullPath = path.resolve(ROOT_DIR, relativePath);

  if (fullPath !== ROOT_DIR && !fullPath.startsWith(ROOT_DIR + path.sep)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('403 Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    if (ext === '.html' || ext === '.js' || ext === '.css' || ext === '.mjs') {
      res.setHeader('Cache-Control', 'no-store');
    }
    fs.createReadStream(fullPath).pipe(res);
  });
}

function createServer() {
  const server = http.createServer(async (req, res) => {
    enhanceResponse(res);
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    if (pathname === '/favicon.ico') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (pathname.startsWith('/api/_lib')) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('403 Forbidden');
      return;
    }
    if (pathname === '/api/health') {
      await handleApiRoute('health', req, res, parsedUrl);
      return;
    }
    if (pathname === '/api/tts') {
      await handleApiRoute('tts', req, res, parsedUrl);
      return;
    }
    if (pathname === '/api/analyze') {
      await handleApiRoute('analyze', req, res, parsedUrl);
      return;
    }
    if (pathname === '/api/groq-tts') {
      await handleApiRoute('groq-tts', req, res, parsedUrl);
      return;
    }
    if (pathname === '/api/hf') {
      await handleApiRoute('hf', req, res, parsedUrl);
      return;
    }
    if (pathname === '/api/elevenlabs') {
      await handleApiRoute('elevenlabs', req, res, parsedUrl);
      return;
    }

    handleStatic(req, res, pathname);
  });

  // Ensure long multi-chunk TTS requests are never cut off by Node HTTP defaults
  server.timeout = 0;
  server.requestTimeout = 0;
  server.headersTimeout = 120000;
  server.keepAliveTimeout = 65000;

  return server;
}

function startWithFallback(server, preferredPorts) {
  let index = 0;

  const tryListen = () => {
    const port = index < preferredPorts.length ? preferredPorts[index++] : 0;
    const onError = (err) => {
      if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES') && port !== 0) {
        tryListen();
      } else {
        console.error('Failed to start server:', err && err.message ? err.message : err);
        process.exit(1);
      }
    };

    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', onError);
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : port;
      const envStatus = fs.existsSync(ENV_FILE) ? 'loaded' : 'not found';
      console.log(`VoxFlow Studio local server running at http://localhost:${actualPort}`);
      console.log(`.env.local: ${envStatus} (values never logged)`);
    });
  };

  tryListen();
}

loadEnvLocal();
const server = createServer();
startWithFallback(server, [3000, 3001, 3002, 3003]);
