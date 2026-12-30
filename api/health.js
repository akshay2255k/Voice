'use strict';

const {
  getProviderEntries,
  getProviderSummary,
  resetProviderCooldowns
} = require('./_lib/providerPool');
const { discoverGroqModels } = require('./_lib/groq');

const DEFAULT_TTS_MODEL = 'gemini-2.5-flash-preview-tts';
const DEFAULT_TEXT_MODEL = 'gemini-3.5-flash-lite';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, x-extra-gemini-keys, x-extra-elevenlabs-keys, x-extra-groq-keys, x-extra-hf-keys'
  );
  res.setHeader('Cache-Control', 'no-store');
}

async function probeElevenLabs(req) {
  const entries = getProviderEntries('elevenlabs', req, { includeExtra: true });
  if (entries.length === 0) {
    return { configured: false, keyCount: 0, ready: false, totalRemainingCredits: 0, keyPool: [] };
  }
  await Promise.all(
    entries.map(async (entry) => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const r = await fetch('https://api.elevenlabs.io/v1/user/subscription', {
          headers: { 'xi-api-key': entry.key },
          signal: controller.signal
        });
        clearTimeout(timer);
        if (r.ok) {
          const d = await r.json().catch(() => null);
          const used = Number(d && d.character_count) || 0;
          const limit = Number(d && d.character_limit) || 0;
          const remaining = Math.max(0, limit - used);
          entry.state.quota = { used, limit, remaining, tier: (d && d.tier) || 'unknown' };
          entry.state.status = remaining > 0 ? 'ready' : 'exhausted';
          entry.state.lastErrorCode = null;
        } else if (r.status === 401 || r.status === 403) {
          entry.state.status = 'invalid';
          entry.state.lastErrorCode = r.status;
        }
      } catch (_) {
        // leave previous state
      }
    })
  );
  const summary = getProviderSummary('elevenlabs', req, { includeExtra: true });
  const totalRemainingCredits = summary.reduce(
    (s, k) => s + (k.status !== 'invalid' && k.quota ? Number(k.quota.remaining) || 0 : 0),
    0
  );
  return {
    configured: true,
    keyCount: summary.length,
    ready: summary.some((k) => k.status === 'ready'),
    totalRemainingCredits,
    keyPool: summary
  };
}

async function probeHf(req) {
  const entries = getProviderEntries('hf', req, { includeExtra: true });
  if (entries.length === 0) {
    return { configured: false, keyCount: 0, masked: 'none', username: null, ready: false, keyPool: [] };
  }
  const primary = entries[0];
  let username = null;
  let ready = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const r = await fetch('https://huggingface.co/api/whoami-v2', {
      headers: { Authorization: `Bearer ${primary.key}` },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (r.ok) {
      const d = await r.json().catch(() => null);
      username = (d && (d.name || d.fullname)) || 'authenticated';
      ready = true;
      primary.state.status = 'ready';
    } else if (r.status === 401) {
      primary.state.status = 'invalid';
    }
  } catch (_) {
    // ignore transient network error
  }
  return {
    configured: true,
    keyCount: entries.length,
    masked: primary.state.masked,
    username,
    ready,
    keyPool: getProviderSummary('hf', req, { includeExtra: true })
  };
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') return res.status(204).end();

  const activeTtsModel = (process.env.GEMINI_TTS_MODEL || DEFAULT_TTS_MODEL).trim();
  const activeTextModel = (process.env.GEMINI_TEXT_MODEL || DEFAULT_TEXT_MODEL).trim();

  if (req.method === 'POST') {
    const provider = req.query && req.query.provider ? String(req.query.provider).toLowerCase() : null;
    resetProviderCooldowns(provider || null, req);
    return res.status(200).json({
      ok: true,
      message: 'Cooldowns reset.',
      keyPool: getProviderSummary('gemini', req),
      pools: {
        gemini: getProviderSummary('gemini', req),
        elevenlabs: getProviderSummary('elevenlabs', req),
        groq: getProviderSummary('groq', req),
        hf: getProviderSummary('hf', req)
      }
    });
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, message: 'Use GET /api/health.' });
  }

  const geminiEntries = getProviderEntries('gemini', req, { includeExtra: true });
  const testAll = req.query && (req.query.testAll === '1' || req.query.testAll === 'true');
  const toProbe = testAll ? geminiEntries : geminiEntries.slice(0, 1);

  let availableTtsModels = [];
  let anyGeminiOk = false;
  let lastStatus = geminiEntries.length ? 200 : 503;

  for (const entry of toProbe) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 9000);
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
        headers: { 'x-goog-api-key': entry.key },
        signal: controller.signal
      });
      clearTimeout(timeout);
      lastStatus = r.status;
      if (r.ok) {
        anyGeminiOk = true;
        entry.state.status = 'ready';
        entry.state.lastErrorCode = null;
        if (availableTtsModels.length === 0) {
          const payload = await r.json().catch(() => null);
          const models = Array.isArray(payload && payload.models) ? payload.models : [];
          availableTtsModels = models
            .map((m) => (m && typeof m.name === 'string' ? m.name.replace(/^models\//, '') : ''))
            .filter((n) => n && n.toLowerCase().includes('tts'))
            .sort();
        }
      } else if (r.status === 401 || r.status === 403) {
        entry.state.status = 'invalid';
        entry.state.lastErrorCode = r.status;
      } else if (r.status === 429) {
        entry.state.modelCooldowns['__health__'] = { until: Date.now() + 45000, errorCode: 429 };
      }
    } catch (_) {
      lastStatus = 502;
    }
  }

  const [groqInfo, elInfo, hfInfo] = await Promise.all([
    discoverGroqModels(),
    probeElevenLabs(req),
    probeHf(req)
  ]);

  const geminiSummary = getProviderSummary('gemini', req, { includeExtra: true });
  const groqSummary = getProviderSummary('groq', req, { includeExtra: true });

  return res.status(200).json({
    ok: anyGeminiOk || elInfo.ready || groqInfo.configured || hfInfo.ready,
    configured: geminiEntries.length > 0,
    keyFormat: geminiEntries[0] ? geminiEntries[0].state.keyFormat : 'none',
    statusCode: anyGeminiOk ? 200 : lastStatus,
    activeTtsModel,
    activeTextModel,
    availableTtsModels,
    keyPool: geminiSummary,
    providers: {
      gemini: {
        configured: geminiEntries.length > 0,
        keyCount: geminiEntries.length,
        ready: anyGeminiOk,
        availableTtsModels,
        keyPool: geminiSummary
      },
      elevenlabs: elInfo,
      groq: {
        configured: Boolean(groqInfo.configured || groqSummary.length > 0),
        keyCount: groqSummary.length,
        masked: groqInfo.masked || (groqSummary[0] && groqSummary[0].masked) || 'none',
        activeChatModel: groqInfo.activeChatModel || '',
        availableTtsModels: groqInfo.availableTtsModels || [],
        ready: Boolean((groqInfo.configured || groqSummary.length > 0) && groqInfo.activeChatModel),
        keyPool: groqSummary
      },
      hf: hfInfo
    },
    message: anyGeminiOk
      ? `Gemini TTS ready (${geminiEntries.length} keys) · ElevenLabs ${elInfo.ready ? `${elInfo.totalRemainingCredits.toLocaleString()} credits` : 'offline'} · Groq ${groqInfo.activeChatModel ? 'ready' : 'offline'}`
      : `Gemini status HTTP ${lastStatus} · Check Key Pool Manager.`
  });
};
