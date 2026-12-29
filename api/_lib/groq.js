'use strict';

const GROQ_BASE = 'https://api.groq.com/openai/v1';
const CACHE_TTL_MS = 5 * 60 * 1000;

let cachedModels = null;
let cachedAt = 0;

function getGroqKey() {
  return (process.env.GROQ_API_KEY || '').trim();
}

function maskKey(raw) {
  if (!raw || raw.length < 4) return 'none';
  return `…${raw.slice(-4)}`;
}

function pickBestChatModel(allIds) {
  const preferred = [
    'qwen/qwen3.8-27b',
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant'
  ];
  for (const id of preferred) {
    if (allIds.includes(id)) return id;
  }
  const candidate = allIds.find(
    (id) => !/whisper|tts|orpheus|playai|guard|safeguard|embed/i.test(id)
  );
  return candidate || '';
}

async function discoverGroqModels({ force = false } = {}) {
  const key = getGroqKey();
  if (!key) {
    return {
      configured: false,
      masked: 'none',
      activeChatModel: '',
      availableChatModels: [],
      availableTtsModels: [],
      error: 'GROQ_API_KEY is not configured.'
    };
  }

  if (!force && cachedModels && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedModels;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(`${GROQ_BASE}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      signal: controller.signal
    });
    clearTimeout(timer);

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        configured: true,
        masked: maskKey(key),
        activeChatModel: '',
        availableChatModels: [],
        availableTtsModels: [],
        statusCode: res.status,
        error: (data && data.error && data.error.message) || `HTTP ${res.status}`
      };
    }

    const allIds = Array.isArray(data && data.data)
      ? data.data.map((m) => m.id).filter(Boolean).sort()
      : [];

    const availableTtsModels = allIds.filter((id) =>
      /tts|orpheus|playai|speech/i.test(id)
    );
    const availableChatModels = allIds.filter(
      (id) => !/whisper|tts|orpheus|playai|guard|safeguard|embed/i.test(id)
    );
    const activeChatModel = pickBestChatModel(allIds);

    cachedModels = {
      configured: true,
      masked: maskKey(key),
      activeChatModel,
      availableChatModels,
      availableTtsModels,
      statusCode: 200,
      error: null
    };
    cachedAt = Date.now();
    return cachedModels;
  } catch (err) {
    clearTimeout(timer);
    return {
      configured: true,
      masked: maskKey(key),
      activeChatModel: '',
      availableChatModels: [],
      availableTtsModels: [],
      statusCode: 502,
      error: err && err.name === 'AbortError' ? 'Groq model check timed out.' : err.message
    };
  }
}

async function groqChatCompletion({
  messages,
  model = '',
  jsonMode = false,
  temperature = 0.2,
  timeoutMs = 35000
}) {
  const key = getGroqKey();
  if (!key) {
    return { ok: false, status: 500, error: 'GROQ_API_KEY is not configured.' };
  }

  let targetModel = model;
  if (!targetModel) {
    const disc = await discoverGroqModels();
    targetModel = disc.activeChatModel;
  }
  if (!targetModel) {
    return { ok: false, status: 404, error: 'No active Groq chat model discovered on this key.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const payload = {
    model: targetModel,
    messages,
    temperature
  };
  if (jsonMode) {
    payload.response_format = { type: 'json_object' };
  }

  try {
    const res = await fetch(`${GROQ_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        model: targetModel,
        error: (data && data.error && data.error.message) || `Groq HTTP ${res.status}`
      };
    }

    const text =
      (data &&
        data.choices &&
        data.choices[0] &&
        data.choices[0].message &&
        data.choices[0].message.content) ||
      '';

    return {
      ok: true,
      status: 200,
      model: targetModel,
      text: String(text).trim()
    };
  } catch (err) {
    clearTimeout(timer);
    const isAbort = err && err.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 504 : 502,
      model: targetModel,
      error: isAbort ? 'Groq request timed out.' : err.message
    };
  }
}

module.exports = {
  getGroqKey,
  maskKey,
  discoverGroqModels,
  groqChatCompletion
};
