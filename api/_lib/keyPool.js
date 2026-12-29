'use strict';

const crypto = require('crypto');

const MAX_NUMBERED_KEYS = 20;
const DEFAULT_COOLDOWN_429_MS = 45000;
const DEFAULT_COOLDOWN_503_MS = 15000;

// In-memory state keyed by non-reversible short hash (never stores raw secret)
// Each key entry tracks global auth validity + per-model cooldowns.
const keyStateMap = new Map();
let roundRobinCursor = 0;

function hashKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 12);
}

function maskKey(rawKey) {
  if (!rawKey || rawKey.length < 4) return '…****';
  return `…${rawKey.slice(-4)}`;
}

function detectKeyFormat(rawKey) {
  if (!rawKey || typeof rawKey !== 'string' || !rawKey.trim()) return 'none';
  const trimmed = rawKey.trim();
  if (trimmed.startsWith('AIza')) return 'AIza';
  if (trimmed.startsWith('AQ.')) return 'AQ';
  return 'other';
}

function splitKeyList(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(/[,;\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseExtraKeysHeader(req) {
  if (!req || !req.headers) return [];
  const headerVal = req.headers['x-extra-gemini-keys'];
  if (!headerVal || typeof headerVal !== 'string') return [];
  const trimmed = headerVal.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        return arr
          .filter((item) => typeof item === 'string')
          .map((s) => s.trim())
          .filter(Boolean);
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

function getPoolEntries(req, { includeExtra = true } = {}) {
  const entries = [];
  const seen = new Set();
  const now = Date.now();

  const pushKey = (raw, source) => {
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!key) return;
    const h = hashKey(key);
    if (seen.has(h)) return;
    seen.add(h);

    let st = keyStateMap.get(h);
    if (!st) {
      st = {
        hash: h,
        source,
        masked: maskKey(key),
        keyFormat: detectKeyFormat(key),
        status: 'ready', // global auth status: 'ready' | 'invalid'
        modelCooldowns: {}, // modelId -> { until: number, errorCode: number }
        requests: 0,
        failures: 0,
        lastErrorCode: null
      };
      keyStateMap.set(h, st);
    } else {
      pruneExpiredCooldowns(st, now);
    }

    entries.push({
      key,
      hash: h,
      id: `Key #${entries.length + 1}`,
      source,
      state: st
    });
  };

  // 1. GEMINI_API_KEYS (comma, semicolon, or newline separated)
  for (const k of splitKeyList(process.env.GEMINI_API_KEYS || '')) {
    pushKey(k, 'env');
  }

  // 2. Numbered keys GEMINI_API_KEY_1 ... GEMINI_API_KEY_20
  for (let i = 1; i <= MAX_NUMBERED_KEYS; i++) {
    const k = process.env[`GEMINI_API_KEY_${i}`];
    if (k) pushKey(k, 'env');
  }

  // 3. Fallback single key GEMINI_API_KEY
  if (process.env.GEMINI_API_KEY) {
    pushKey(process.env.GEMINI_API_KEY, 'env');
  }

  // 4. Optional request-supplied extra keys from browser local UI
  if (includeExtra && req) {
    for (const k of parseExtraKeysHeader(req)) {
      pushKey(k, 'local-ui');
    }
  }

  return entries;
}

function getPoolSummary(req, { includeExtra = true } = {}) {
  const now = Date.now();
  const entries = getPoolEntries(req, { includeExtra });
  return entries.map((e) => {
    const st = e.state;
    pruneExpiredCooldowns(st, now);

    const modelCooldowns = {};
    let maxCooldownSec = 0;
    for (const [m, info] of Object.entries(st.modelCooldowns)) {
      if (info && info.until > now) {
        const rem = Math.ceil((info.until - now) / 1000);
        modelCooldowns[m] = rem;
        if (rem > maxCooldownSec) maxCooldownSec = rem;
      }
    }

    const effectiveStatus =
      st.status === 'invalid'
        ? 'invalid'
        : maxCooldownSec > 0
        ? 'partial-cooldown'
        : 'ready';

    return {
      id: e.id,
      source: e.source,
      masked: st.masked,
      keyFormat: st.keyFormat,
      status: effectiveStatus === 'partial-cooldown' ? 'ready' : effectiveStatus,
      cooldownModels: modelCooldowns,
      cooldownRemainingSec: maxCooldownSec,
      requests: st.requests,
      failures: st.failures,
      lastErrorCode: st.lastErrorCode
    };
  });
}

function resetCooldowns(req) {
  const entries = getPoolEntries(req, { includeExtra: true });
  for (const e of entries) {
    e.state.status = 'ready';
    e.state.modelCooldowns = {};
    e.state.lastErrorCode = null;
  }
}

function resetAllStateForTests() {
  keyStateMap.clear();
  roundRobinCursor = 0;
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

/**
 * Execute operationFn({ key, id, source, masked }) using round-robin + per-(key, model) cooldowns.
 * - 429 / 503 cools down ONLY (keyHash, modelId)
 * - 401 / 403 marks key globally 'invalid'
 * - 404 returns immediately without burning keys
 */
async function runWithKeyPool(req, operationFn, options = {}) {
  const autoFailover = options.autoFailover !== false;
  const modelId = normalizeModelId(options.modelId);
  const entries = getPoolEntries(req, { includeExtra: true });

  if (entries.length === 0) {
    return {
      ok: false,
      status: 500,
      code: 'MISSING_API_KEY',
      error: 'No Gemini API keys configured.',
      details:
        'Add GEMINI_API_KEY / GEMINI_API_KEYS to .env.local or Vercel Environment Variables, or add local keys in Key Pool Manager.',
      keySlot: 'none',
      failovers: 0,
      retryAfterSec: 0
    };
  }

  const now = Date.now();
  const readyIndices = [];
  let soonestCooldownUntil = Infinity;
  let soonestSlot = entries[0].id;

  for (let i = 0; i < entries.length; i++) {
    const st = entries[i].state;
    pruneExpiredCooldowns(st, now);

    if (st.status === 'invalid') {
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
    return {
      ok: false,
      status: hasCooling ? 429 : 401,
      code: hasCooling ? 'MODEL_COOLDOWN' : 'ALL_KEYS_INVALID',
      error: hasCooling
        ? `All keys are cooling down for ${modelId}. Next ready in ~${waitSec}s.`
        : 'All configured API keys are invalid or unauthorized.',
      details: hasCooling
        ? 'Try another TTS model or wait for the automatic cooldown timer to resume.'
        : 'Open Key Pool Manager to verify your API key(s).',
      keySlot: soonestSlot,
      failovers: 0,
      retryAfterSec: waitSec
    };
  }

  const startPos = roundRobinCursor % readyIndices.length;
  roundRobinCursor = (roundRobinCursor + 1) % 1000000;

  const order = [];
  for (let offset = 0; offset < readyIndices.length; offset++) {
    order.push(readyIndices[(startPos + offset) % readyIndices.length]);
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
      masked: entry.state.masked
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
    entry.state.failures += 1;
    entry.state.lastErrorCode = status;

    let retryAfterSec = 0;
    if (status === 429 || status === 503) {
      const defaultMs = status === 429 ? DEFAULT_COOLDOWN_429_MS : DEFAULT_COOLDOWN_503_MS;
      const cooldownMs = parseRetryAfterMs(outcome.headers, outcome.errorMessage, defaultMs);
      retryAfterSec = Math.max(1, Math.ceil(cooldownMs / 1000));
      entry.state.modelCooldowns[modelId] = {
        until: Date.now() + cooldownMs,
        errorCode: status
      };
    } else if (status === 401 || status === 403) {
      entry.state.status = 'invalid';
      entry.state.modelCooldowns = {};
    }

    lastOutcome = {
      ...outcome,
      keySlot: entry.id,
      failovers,
      retryAfterSec
    };

    // 404 model-not-found: do NOT burn through all keys
    if (status === 404) {
      return lastOutcome;
    }

    if ([429, 503, 401, 403].includes(status) && autoFailover && attempt < order.length - 1) {
      failovers += 1;
      continue;
    }

    return lastOutcome;
  }

  return lastOutcome;
}

module.exports = {
  getPoolEntries,
  getPoolSummary,
  resetCooldowns,
  resetAllStateForTests,
  runWithKeyPool,
  detectKeyFormat,
  maskKey
};
