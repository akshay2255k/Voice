'use strict';

const crypto = require('crypto');

const MAX_NUMBERED_KEYS = 20;
const DEFAULT_COOLDOWN_429_MS = 45000;
const DEFAULT_COOLDOWN_503_MS = 15000;

const PROVIDER_ENV_CONFIG = {
  gemini: {
    listVars: ['GEMINI_API_KEYS'],
    numberedPrefix: 'GEMINI_API_KEY_',
    singleVars: ['GEMINI_API_KEY'],
    extraHeader: 'x-extra-gemini-keys',
    label: 'Gemini'
  },
  elevenlabs: {
    listVars: ['ELEVENLABS_API_KEYS'],
    numberedPrefix: 'ELEVENLABS_API_KEY_',
    singleVars: ['ELEVENLABS_API_KEY'],
    extraHeader: 'x-extra-elevenlabs-keys',
    label: 'ElevenLabs'
  },
  groq: {
    listVars: ['GROQ_API_KEYS'],
    numberedPrefix: 'GROQ_API_KEY_',
    singleVars: ['GROQ_API_KEY'],
    extraHeader: 'x-extra-groq-keys',
    label: 'Groq'
  },
  hf: {
    listVars: ['HF_TOKENS'],
    numberedPrefix: 'HF_TOKEN_',
    singleVars: ['HF_TOKEN'],
    extraHeader: 'x-extra-hf-keys',
    label: 'Hugging Face'
  }
};

// In-memory state keyed by `${provider}:${shortHash}` (never stores raw secret)
const stateMap = new Map();
const cursors = new Map();

function hashKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 12);
}

function maskKey(rawKey) {
  if (!rawKey || rawKey.length < 4) return '…****';
  return `…${rawKey.slice(-4)}`;
}

function detectKeyFormat(rawKey) {
  if (!rawKey || typeof rawKey !== 'string' || !rawKey.trim()) return 'none';
  const t = rawKey.trim();
  if (t.startsWith('AIza')) return 'AIza';
  if (t.startsWith('AQ.')) return 'AQ';
  if (t.startsWith('sk_')) return 'sk_';
  if (t.startsWith('gsk_')) return 'gsk_';
  if (t.startsWith('hf_')) return 'hf_';
  return 'other';
}

function splitKeyList(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(/[,;\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseExtraKeysHeader(req, headerName) {
  if (!req || !req.headers || !headerName) return [];
  const headerVal = req.headers[headerName.toLowerCase()];
  if (!headerVal || typeof headerVal !== 'string') return [];
  const trimmed = headerVal.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        return arr.filter((i) => typeof i === 'string').map((s) => s.trim()).filter(Boolean);
      }
    } catch (_) {
      return [];
    }
  }
  return splitKeyList(trimmed);
}

function normalizeModelId(modelId) {
  const m = typeof modelId === 'string' ? modelId.trim() : '';
  return m || '__default__';
}

function pruneExpiredCooldowns(st, now = Date.now()) {
  if (!st || !st.modelCooldowns) return;
  for (const [m, info] of Object.entries(st.modelCooldowns)) {
    if (!info || info.until <= now) {
      delete st.modelCooldowns[m];
    }
  }
}

function getProviderEntries(provider, req, { includeExtra = true } = {}) {
  const cfg = PROVIDER_ENV_CONFIG[provider];
  if (!cfg) return [];

  const entries = [];
  const seen = new Set();
  const now = Date.now();

  const pushKey = (raw, source) => {
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!key) return;
    const h = hashKey(key);
    if (seen.has(h)) return;
    seen.add(h);

    const mapKey = `${provider}:${h}`;
    let st = stateMap.get(mapKey);
    if (!st) {
      st = {
        provider,
        hash: h,
        source,
        masked: maskKey(key),
        keyFormat: detectKeyFormat(key),
        status: 'ready', // 'ready' | 'exhausted' | 'invalid'
        statusReason: '',
        modelCooldowns: {},
        requests: 0,
        failures: 0,
        lastErrorCode: null,
        quota: null // provider-specific live metadata (e.g., ElevenLabs remaining credits)
      };
      stateMap.set(mapKey, st);
    } else {
      pruneExpiredCooldowns(st, now);
    }

    entries.push({
      provider,
      key,
      hash: h,
      id: `Key #${entries.length + 1}`,
      source,
      state: st
    });
  };

  for (const v of cfg.listVars) {
    for (const k of splitKeyList(process.env[v] || '')) {
      pushKey(k, 'env');
    }
  }
  for (let i = 1; i <= MAX_NUMBERED_KEYS; i++) {
    const k = process.env[`${cfg.numberedPrefix}${i}`];
    if (k) pushKey(k, 'env');
  }
  for (const v of cfg.singleVars) {
    if (process.env[v]) pushKey(process.env[v], 'env');
  }
  if (includeExtra && req) {
    for (const k of parseExtraKeysHeader(req, cfg.extraHeader)) {
      pushKey(k, 'local-ui');
    }
  }

  return entries;
}

function getProviderSummary(provider, req, { includeExtra = true } = {}) {
  const now = Date.now();
  const entries = getProviderEntries(provider, req, { includeExtra });
  return entries.map((e) => {
    const st = e.state;
    pruneExpiredCooldowns(st, now);
    const cooldownModels = {};
    let maxCooldownSec = 0;
    for (const [m, info] of Object.entries(st.modelCooldowns)) {
      if (info && info.until > now) {
        const rem = Math.ceil((info.until - now) / 1000);
        cooldownModels[m] = rem;
        if (rem > maxCooldownSec) maxCooldownSec = rem;
      }
    }
    return {
      id: e.id,
      provider,
      source: e.source,
      masked: st.masked,
      keyFormat: st.keyFormat,
      status: st.status,
      statusReason: st.statusReason || '',
      cooldownModels,
      cooldownRemainingSec: maxCooldownSec,
      requests: st.requests,
      failures: st.failures,
      lastErrorCode: st.lastErrorCode,
      quota: st.quota || null
    };
  });
}

function resetProviderCooldowns(provider, req) {
  const targets = provider ? [provider] : Object.keys(PROVIDER_ENV_CONFIG);
  for (const p of targets) {
    for (const e of getProviderEntries(p, req, { includeExtra: true })) {
      e.state.status = 'ready';
      e.state.statusReason = '';
      e.state.modelCooldowns = {};
      e.state.lastErrorCode = null;
    }
  }
}

function resetAllStateForTests() {
  stateMap.clear();
  cursors.clear();
}

function parseRetryAfterMs(headers, errorMessage, defaultMs) {
  if (headers && typeof headers.get === 'function') {
    const ra = headers.get('retry-after');
    if (ra) {
      const secs = Number(ra);
      if (Number.isFinite(secs) && secs > 0) {
        return Math.min(secs * 1000, 120000);
      }
      const dateMs = Date.parse(ra);
      if (Number.isFinite(dateMs) && dateMs > Date.now()) {
        return Math.min(dateMs - Date.now(), 120000);
      }
    }
  }
  if (typeof errorMessage === 'string') {
    const m = errorMessage.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*s/i);
    if (m) {
      const secs = Number(m[1]);
      if (Number.isFinite(secs) && secs > 0) {
        return Math.min(Math.ceil(secs * 1000), 120000);
      }
    }
  }
  return defaultMs;
}

function isQuotaExhaustionError(status, message) {
  const msg = String(message || '').toLowerCase();
  if (status === 402) return true;
  if (/quota_exceeded|insufficient_credits|character_limit|exceeds your quota|daily limit/i.test(msg)) {
    return true;
  }
  return false;
}

async function runWithProviderPool(provider, req, operationFn, options = {}) {
  const autoFailover = options.autoFailover !== false;
  const modelId = normalizeModelId(options.modelId);
  const requiredCredits = Number(options.requiredCredits) || 0;
  const entries = getProviderEntries(provider, req, { includeExtra: true });
  const label = (PROVIDER_ENV_CONFIG[provider] && PROVIDER_ENV_CONFIG[provider].label) || provider;

  if (entries.length === 0) {
    return {
      ok: false,
      status: 500,
      code: 'MISSING_API_KEY',
      error: `No ${label} API keys configured.`,
      details: `Add a ${label} key in .env.local / Vercel Environment Variables or in the Key Pool Manager.`,
      keySlot: 'none',
      failovers: 0,
      retryAfterSec: 0
    };
  }

  const now = Date.now();
  const readyIndices = [];
  let soonestCooldownUntil = Infinity;
  let soonestSlot = entries[0].id;
  let exhaustedCount = 0;

  for (let i = 0; i < entries.length; i++) {
    const st = entries[i].state;
    pruneExpiredCooldowns(st, now);

    if (st.status === 'invalid') continue;
    if (st.status === 'exhausted') {
      exhaustedCount += 1;
      continue;
    }

    if (
      requiredCredits > 0 &&
      st.quota &&
      Number.isFinite(st.quota.remaining) &&
      st.quota.remaining < requiredCredits
    ) {
      exhaustedCount += 1;
      continue;
    }

    const mc = st.modelCooldowns[modelId];
    if (mc && mc.until > now) {
      if (mc.until < soonestCooldownUntil) {
        soonestCooldownUntil = mc.until;
        soonestSlot = entries[i].id;
      }
      continue;
    }

    readyIndices.push(i);
  }

  if (readyIndices.length === 0) {
    const hasCooling = Number.isFinite(soonestCooldownUntil) && soonestCooldownUntil > now;
    const waitSec = hasCooling ? Math.max(1, Math.ceil((soonestCooldownUntil - now) / 1000)) : 0;
    if (hasCooling) {
      return {
        ok: false,
        status: 429,
        code: 'MODEL_COOLDOWN',
        error: `All ${label} keys are cooling down for ${modelId}. Next ready in ~${waitSec}s.`,
        details: 'Auto-Pilot will wait and automatically resume when the cooldown clears.',
        keySlot: soonestSlot,
        failovers: 0,
        retryAfterSec: waitSec
      };
    }
    if (exhaustedCount > 0) {
      return {
        ok: false,
        status: 402,
        code: 'ALL_KEYS_EXHAUSTED',
        error: `All ${label} keys are exhausted or lack enough credits for this request.`,
        details: `Add another ${label} key in Key Pool Manager or shorten the text.`,
        keySlot: entries[0].id,
        failovers: 0,
        retryAfterSec: 0
      };
    }
    return {
      ok: false,
      status: 401,
      code: 'ALL_KEYS_INVALID',
      error: `All configured ${label} keys are invalid or unauthorized.`,
      details: `Open Key Pool Manager to verify your ${label} key(s).`,
      keySlot: entries[0].id,
      failovers: 0,
      retryAfterSec: 0
    };
  }

  const cursorKey = `${provider}:${modelId}`;
  const startPos = (cursors.get(cursorKey) || 0) % readyIndices.length;
  cursors.set(cursorKey, (startPos + 1) % 1000000);

  const order = [];
  for (let off = 0; off < readyIndices.length; off++) {
    order.push(readyIndices[(startPos + off) % readyIndices.length]);
  }

  let failovers = 0;
  let lastOutcome = null;

  for (let attempt = 0; attempt < order.length; attempt++) {
    const entry = entries[order[attempt]];
    entry.state.requests += 1;

    const outcome = await operationFn({
      key: entry.key,
      id: entry.id,
      source: entry.source,
      masked: entry.state.masked,
      state: entry.state
    });

    if (outcome && outcome.ok) {
      entry.state.lastErrorCode = null;
      delete entry.state.modelCooldowns[modelId];
      return {
        ...outcome,
        keySlot: entry.id,
        failovers
      };
    }

    const status = outcome && outcome.status ? outcome.status : 500;
    const errMsg = outcome && outcome.errorMessage ? outcome.errorMessage : '';
    entry.state.failures += 1;
    entry.state.lastErrorCode = status;

    let retryAfterSec = 0;
    if (isQuotaExhaustionError(status, errMsg)) {
      entry.state.status = 'exhausted';
      entry.state.statusReason = errMsg.slice(0, 120) || 'Quota exhausted';
    } else if (status === 429 || status === 503) {
      const defaultMs = status === 429 ? DEFAULT_COOLDOWN_429_MS : DEFAULT_COOLDOWN_503_MS;
      const cooldownMs = parseRetryAfterMs(outcome.headers, errMsg, defaultMs);
      retryAfterSec = Math.max(1, Math.ceil(cooldownMs / 1000));
      entry.state.modelCooldowns[modelId] = {
        until: Date.now() + cooldownMs,
        errorCode: status
      };
    } else if (status === 401 || status === 403) {
      entry.state.status = 'invalid';
      entry.state.statusReason = errMsg.slice(0, 120) || `HTTP ${status}`;
      entry.state.modelCooldowns = {};
    }

    lastOutcome = {
      ...outcome,
      keySlot: entry.id,
      failovers,
      retryAfterSec
    };

    if (status === 404) return lastOutcome;

    if (
      (isQuotaExhaustionError(status, errMsg) || [429, 503, 401, 403].includes(status)) &&
      autoFailover &&
      attempt < order.length - 1
    ) {
      failovers += 1;
      continue;
    }

    return lastOutcome;
  }

  return lastOutcome;
}

module.exports = {
  PROVIDER_ENV_CONFIG,
  getProviderEntries,
  getProviderSummary,
  resetProviderCooldowns,
  resetAllStateForTests,
  runWithProviderPool,
  detectKeyFormat,
  maskKey
};
