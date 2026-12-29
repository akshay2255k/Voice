'use strict';

const { getPoolEntries, getPoolSummary, resetCooldowns } = require('./_lib/keyPool');
const { discoverGroqModels } = require('./_lib/groq');

async function getHfHealth() {
  const token = (process.env.HF_TOKEN || '').trim();
  if (!token) {
    return { configured: false, masked: 'none', username: null, ready: false };
  }
  const masked = token.length >= 4 ? `…${token.slice(-4)}` : '…****';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const r = await fetch('https://huggingface.co/api/whoami-v2', {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!r.ok) return { configured: true, masked, username: null, ready: false, statusCode: r.status };
    const d = await r.json().catch(() => null);
    return { configured: true, masked, username: (d && (d.name || d.fullname)) || 'authenticated', ready: true, statusCode: 200 };
  } catch (_) {
    clearTimeout(timer);
    return { configured: true, masked, username: null, ready: false };
  }
}

const DEFAULT_TTS_MODEL = 'gemini-2.5-flash-preview-tts';
const DEFAULT_TEXT_MODEL = 'gemini-3.5-flash-lite';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-extra-gemini-keys');
  res.setHeader('Cache-Control', 'no-store');
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const activeTtsModel = (process.env.GEMINI_TTS_MODEL || DEFAULT_TTS_MODEL).trim();
  const activeTextModel = (process.env.GEMINI_TEXT_MODEL || DEFAULT_TEXT_MODEL).trim();

  if (req.method === 'POST') {
    // Allow safe cooldown reset from Key Pool Manager without exposing secrets
    resetCooldowns(req);
    return res.status(200).json({
      ok: true,
      message: 'Key pool cooldowns reset.',
      keyPool: getPoolSummary(req)
    });
  }

  if (req.method !== 'GET') {
    return res.status(405).json({
      ok: false,
      configured: false,
      keyFormat: 'none',
      statusCode: 405,
      activeTtsModel,
      availableTtsModels: [],
      keyPool: [],
      message: 'Method not allowed. Use GET /api/health.'
    });
  }

  const entries = getPoolEntries(req, { includeExtra: true });
  const configured = entries.length > 0;
  const keyPool = getPoolSummary(req, { includeExtra: true });

  if (!configured) {
    return res.status(200).json({
      ok: false,
      configured: false,
      keyFormat: 'none',
      statusCode: 503,
      activeTtsModel,
      activeTextModel,
      availableTtsModels: [],
      keyPool,
      message:
        'GEMINI_API_KEY is not configured. Add key(s) to .env.local (GEMINI_API_KEY or GEMINI_API_KEYS) or add local keys in Key Pool Manager.'
    });
  }

  const primary = entries.find((e) => e.state.status === 'ready') || entries[0];
  const keyFormat = primary.state.keyFormat;

  // Test health against primary key (and optionally all keys if ?testAll=1)
  const testAll = req.query && (req.query.testAll === '1' || req.query.testAll === 'true');
  const toProbe = testAll ? entries : [primary];

  let lastStatus = 200;
  let availableTtsModels = [];
  let anyOk = false;
  let lastMessage = '';

  for (const entry of toProbe) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
        method: 'GET',
        headers: { 'x-goog-api-key': entry.key },
        signal: controller.signal
      });
      clearTimeout(timeout);

      lastStatus = response.status;
      const payload = await response.json().catch(() => null);

      if (response.ok) {
        anyOk = true;
        if (entry.state.status === 'invalid') {
          entry.state.status = 'ready';
          entry.state.lastErrorCode = null;
        }
        if (availableTtsModels.length === 0) {
          const models = Array.isArray(payload && payload.models) ? payload.models : [];
          availableTtsModels = models
            .map((m) => (m && typeof m.name === 'string' ? m.name.replace(/^models\//, '') : ''))
            .filter((name) => name && name.toLowerCase().includes('tts'))
            .sort();
        }
      } else {
        entry.state.lastErrorCode = response.status;
        if (response.status === 401 || response.status === 403) {
          entry.state.status = 'invalid';
          lastMessage =
            entry.state.keyFormat === 'AQ'
              ? `Key ${entry.id} (${entry.state.masked}) rejected with HTTP ${response.status}. Verify Generative Language API enablement or use an AIza... key.`
              : `Key ${entry.id} (${entry.state.masked}) authentication failed (HTTP ${response.status}).`;
        } else if (response.status === 429) {
          entry.state.modelCooldowns['__health__'] = {
            until: Date.now() + 45000,
            errorCode: 429
          };
          lastMessage = `Key ${entry.id} (${entry.state.masked}) is rate-limited (HTTP 429).`;
        } else {
          lastMessage = `Gemini API returned HTTP ${response.status} on ${entry.id}.`;
        }
      }
    } catch (err) {
      lastStatus = 502;
      lastMessage =
        err && err.name === 'AbortError'
          ? 'Health check timed out while contacting Gemini API.'
          : 'Network error while contacting Gemini API.';
    }
  }

  const [groqInfo, hfInfo] = await Promise.all([
    discoverGroqModels(),
    getHfHealth()
  ]);

  const message = anyOk
    ? `Gemini TTS API is ready (${activeTtsModel}) · ${entries.length} key(s) in pool.`
    : lastMessage || `Gemini API returned HTTP ${lastStatus}.`;

  return res.status(200).json({
    ok: anyOk,
    configured: true,
    keyFormat,
    statusCode: anyOk ? 200 : lastStatus,
    activeTtsModel,
    activeTextModel,
    availableTtsModels,
    keyPool: getPoolSummary(req, { includeExtra: true }),
    providers: {
      gemini: {
        configured: true,
        keyCount: entries.length,
        ready: anyOk,
        availableTtsModels
      },
      groq: {
        configured: Boolean(groqInfo.configured),
        masked: groqInfo.masked || 'none',
        activeChatModel: groqInfo.activeChatModel || '',
        availableTtsModels: groqInfo.availableTtsModels || [],
        ready: Boolean(groqInfo.configured && (groqInfo.activeChatModel || (groqInfo.availableTtsModels || []).length > 0))
      },
      hf: hfInfo
    },
    message
  });
};
