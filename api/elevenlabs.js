'use strict';

const {
  getProviderEntries,
  getProviderSummary,
  runWithProviderPool
} = require('./_lib/providerPool');

const EL_BASE = 'https://api.elevenlabs.io/v1';
const CACHE_TTL_MS = 5 * 60 * 1000;

let cachedModels = null;
let cachedModelsAt = 0;
let cachedVoices = null;
let cachedVoicesAt = 0;

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-extra-elevenlabs-keys');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Key-Slot, X-Key-Failovers, X-ElevenLabs-Model, X-Credits-Used-Estimate, X-Remaining-Credits, Retry-After, Content-Type'
  );
  res.setHeader('Cache-Control', 'no-store');
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return req.body.trim() ? JSON.parse(req.body) : {};
  if (Buffer.isBuffer(req.body)) {
    const s = req.body.toString('utf8').trim();
    return s ? JSON.parse(s) : {};
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function getCostFactorForModel(m) {
  if (m && m.model_rates && Number.isFinite(Number(m.model_rates.character_cost_multiplier))) {
    return Number(m.model_rates.character_cost_multiplier);
  }
  const id = String((m && m.model_id) || m || '').toLowerCase();
  if (id.includes('flash') || id.includes('turbo')) return 0.5;
  return 1.0;
}

function isMalayalamCapable(m) {
  const langs = Array.isArray(m && m.languages) ? m.languages : [];
  if (langs.some((l) => /ml|malayalam/i.test(`${l.language_id || ''} ${l.name || ''}`))) {
    return true;
  }
  const id = String((m && m.model_id) || '').toLowerCase();
  return id.includes('v3') || id.includes('v4') || id.includes('multilingual');
}

async function fetchSubscription(entry) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch(`${EL_BASE}/user/subscription`, {
      headers: { 'xi-api-key': entry.key },
      signal: controller.signal
    });
    clearTimeout(timer);
    const d = await r.json().catch(() => null);
    if (!r.ok) {
      entry.state.lastErrorCode = r.status;
      if (r.status === 401 || r.status === 403) {
        entry.state.status = 'invalid';
        entry.state.statusReason = (d && d.detail && (d.detail.message || d.detail)) || `HTTP ${r.status}`;
      }
      return { ok: false, status: r.status, error: (d && d.detail && (d.detail.message || d.detail)) || `HTTP ${r.status}` };
    }
    const used = Number(d && d.character_count) || 0;
    const limit = Number(d && d.character_limit) || 0;
    const remaining = Math.max(0, limit - used);
    const resetUnix = Number(d && d.next_character_count_reset_unix) || null;
    const tier = (d && d.tier) || 'unknown';
    entry.state.quota = { used, limit, remaining, resetUnix, tier };
    entry.state.status = remaining <= 0 ? 'exhausted' : 'ready';
    entry.state.statusReason = remaining <= 0 ? '0 credits remaining' : '';
    entry.state.lastErrorCode = null;
    return { ok: true, used, limit, remaining, resetUnix, tier };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, status: 502, error: err.message };
  }
}

async function fetchModels(apiKey) {
  if (cachedModels && Date.now() - cachedModelsAt < CACHE_TTL_MS) {
    return cachedModels;
  }
  const r = await fetch(`${EL_BASE}/models`, {
    headers: { 'xi-api-key': apiKey }
  });
  if (!r.ok) return [];
  const raw = await r.json().catch(() => []);
  const arr = Array.isArray(raw) ? raw : [];
  const mapped = arr
    .filter((m) => m && m.can_do_text_to_speech !== false && m.model_id)
    .map((m) => ({
      modelId: m.model_id,
      name: m.name || m.model_id,
      costFactor: getCostFactorForModel(m),
      supportsMalayalam: isMalayalamCapable(m),
      maxChars: m.maximum_text_length_per_request || 5000,
      languagesCount: Array.isArray(m.languages) ? m.languages.length : 0
    }));

  // Prioritize Malayalam-capable & lower-cost models clearly
  const order = ['eleven_v4_turbo', 'eleven_v4', 'eleven_v3', 'eleven_flash_v2_5', 'eleven_multilingual_v2', 'eleven_turbo_v2_5'];
  mapped.sort((a, b) => {
    const ai = order.indexOf(a.modelId);
    const bi = order.indexOf(b.modelId);
    if (ai >= 0 || bi >= 0) {
      return (ai >= 0 ? ai : 99) - (bi >= 0 ? bi : 99);
    }
    return a.name.localeCompare(b.name);
  });

  cachedModels = mapped;
  cachedModelsAt = Date.now();
  return mapped;
}

async function fetchVoices(apiKey) {
  if (cachedVoices && Date.now() - cachedVoicesAt < CACHE_TTL_MS) {
    return cachedVoices;
  }
  const r = await fetch(`${EL_BASE}/voices`, {
    headers: { 'xi-api-key': apiKey }
  });
  if (!r.ok) return [];
  const data = await r.json().catch(() => null);
  const raw = Array.isArray(data && data.voices) ? data.voices : [];
  const mapped = raw.map((v) => ({
    voiceId: v.voice_id,
    name: v.name,
    category: v.category || 'premade',
    labels: v.labels || {},
    previewUrl: v.preview_url || null
  }));
  cachedVoices = mapped;
  cachedVoicesAt = Date.now();
  return mapped;
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') return res.status(204).end();

  if (req.method === 'GET') {
    const entries = getProviderEntries('elevenlabs', req, { includeExtra: true });
    if (entries.length === 0) {
      return res.status(200).json({
        ok: false,
        configured: false,
        totalRemainingCredits: 0,
        keyPool: [],
        models: [],
        voices: [],
        message: 'No ElevenLabs API key configured. Add ELEVENLABS_API_KEY in .env.local or Key Pool Manager.'
      });
    }

    await Promise.all(entries.map((e) => fetchSubscription(e)));
    const firstValid = entries.find((e) => e.state.status !== 'invalid') || entries[0];

    const [models, voices] = await Promise.all([
      fetchModels(firstValid.key).catch(() => []),
      fetchVoices(firstValid.key).catch(() => [])
    ]);

    const summary = getProviderSummary('elevenlabs', req, { includeExtra: true });
    const totalRemainingCredits = summary.reduce(
      (sum, k) => sum + (k.status !== 'invalid' && k.quota ? Number(k.quota.remaining) || 0 : 0),
      0
    );
    const anyReady = summary.some((k) => k.status === 'ready');

    return res.status(200).json({
      ok: anyReady,
      configured: true,
      totalRemainingCredits,
      keyPool: summary,
      models,
      voices,
      message: anyReady
        ? `ElevenLabs ready · ${totalRemainingCredits.toLocaleString()} credits remaining across ${summary.length} key(s).`
        : 'ElevenLabs keys are invalid or exhausted.'
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Only GET and POST /api/elevenlabs are allowed.' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (_) {
    return res.status(400).json({ error: 'Invalid JSON body.', code: 'INVALID_JSON' });
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return res.status(400).json({ error: 'Text is required.', code: 'EMPTY_TEXT' });

  const modelId = typeof body.modelId === 'string' && body.modelId.trim()
    ? body.modelId.trim()
    : 'eleven_flash_v2_5';
  const voiceId = typeof body.voiceId === 'string' && body.voiceId.trim()
    ? body.voiceId.trim()
    : 'JBFqnCBsd6RMkjVDRZzb'; // George (default premade)

  const costFactor = getCostFactorForModel({ model_id: modelId });
  const estimatedCredits = Math.max(1, Math.ceil(text.length * costFactor));
  const autoFailover = body.autoFailover !== false;

  const voiceSettings = {
    stability: Number.isFinite(Number(body.stability)) ? Math.max(0, Math.min(1, Number(body.stability))) : 0.5,
    similarity_boost: Number.isFinite(Number(body.similarityBoost)) ? Math.max(0, Math.min(1, Number(body.similarityBoost))) : 0.75
  };
  if (Number.isFinite(Number(body.style))) {
    voiceSettings.style = Math.max(0, Math.min(1, Number(body.style)));
  }
  if (Number.isFinite(Number(body.speed))) {
    voiceSettings.speed = Math.max(0.7, Math.min(1.2, Number(body.speed)));
  }

  const outcome = await runWithProviderPool(
    'elevenlabs',
    req,
    async ({ key, state }) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 50000);
      try {
        const url = `${EL_BASE}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
        const elRes = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'xi-api-key': key
          },
          body: JSON.stringify({
            text,
            model_id: modelId,
            voice_settings: voiceSettings
          }),
          signal: controller.signal
        });
        clearTimeout(timer);

        if (!elRes.ok) {
          const errJson = await elRes.json().catch(() => null);
          const msg =
            (errJson && errJson.detail && (errJson.detail.message || errJson.detail)) ||
            `ElevenLabs HTTP ${elRes.status}`;
          return {
            ok: false,
            status: elRes.status,
            headers: elRes.headers,
            errorMessage: typeof msg === 'string' ? msg : JSON.stringify(msg)
          };
        }

        const audioBuf = Buffer.from(await elRes.arrayBuffer());
        // Deduct estimated credits from in-memory quota immediately
        if (state.quota && Number.isFinite(state.quota.remaining)) {
          state.quota.used += estimatedCredits;
          state.quota.remaining = Math.max(0, state.quota.remaining - estimatedCredits);
          if (state.quota.remaining <= 0) {
            state.status = 'exhausted';
            state.statusReason = '0 credits remaining';
          }
        }
        return {
          ok: true,
          status: 200,
          audioBuf,
          remainingCredits: state.quota ? state.quota.remaining : null,
          contentType: elRes.headers.get('content-type') || 'audio/mpeg'
        };
      } catch (err) {
        clearTimeout(timer);
        const isAbort = err && err.name === 'AbortError';
        return {
          ok: false,
          status: isAbort ? 504 : 502,
          errorMessage: isAbort ? 'ElevenLabs request timed out.' : err.message
        };
      }
    },
    { autoFailover, modelId, requiredCredits: estimatedCredits }
  );

  res.setHeader('X-Key-Slot', (outcome && outcome.keySlot) || 'none');
  res.setHeader('X-Key-Failovers', String((outcome && outcome.failovers) || 0));
  res.setHeader('X-ElevenLabs-Model', modelId);
  res.setHeader('X-Credits-Used-Estimate', String(estimatedCredits));

  if (!outcome || !outcome.ok) {
    const status = (outcome && outcome.status) || 502;
    if (status === 429 && outcome.retryAfterSec) {
      res.setHeader('Retry-After', String(outcome.retryAfterSec));
    }
    return res.status(status).json({
      error: (outcome && (outcome.error || outcome.errorMessage)) || 'ElevenLabs synthesis failed.',
      code: (outcome && outcome.code) || 'ELEVENLABS_ERROR',
      details: (outcome && outcome.details) || null,
      keySlot: (outcome && outcome.keySlot) || 'none',
      retryAfterSec: (outcome && outcome.retryAfterSec) || undefined
    });
  }

  if (Number.isFinite(outcome.remainingCredits)) {
    res.setHeader('X-Remaining-Credits', String(outcome.remainingCredits));
  }
  res.setHeader('Content-Type', outcome.contentType || 'audio/mpeg');
  res.setHeader('Content-Length', String(outcome.audioBuf.length));
  return res.status(200).send(outcome.audioBuf);
};
