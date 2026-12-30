'use strict';

const {
  getProviderEntries,
  getProviderSummary,
  runWithProviderPool
} = require('./_lib/providerPool');

const EL_BASE = 'https://api.elevenlabs.io/v1';
const CACHE_TTL_MS = 5 * 60 * 1000;
const ALLOWED_FORMATS = new Set([
  'mp3_44100_128',
  'mp3_44100_192',
  'mp3_22050_32',
  'pcm_24000'
]);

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
    'X-Key-Slot, X-Key-Failovers, X-ElevenLabs-Model, X-Credits-Used-Estimate, X-Overall-Credits, X-Remaining-Credits, X-Tags-Stripped, Retry-After, Content-Type'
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
  if (id.includes('flash') || id.includes('turbo') || id.includes('conversational')) return 0.5;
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

function supportsAudioTagsForId(modelId) {
  const id = String(modelId || '').toLowerCase();
  return id.includes('eleven_v4') || id.includes('eleven_v3');
}

function wrapPcmToWav(pcmBuffer, sampleRate = 24000) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function stripInlineAudioTags(text) {
  return String(text || '')
    .replace(/\[(?:excited|warm|curious|serious|dramatic|whispers|whisper|laughs|laugh|sighs|sigh|pause|calm|confident|playful|sad|happy|expressive|gasp|chuckles)\]/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function snapV3Stability(val) {
  if (val < 0.25) return 0.0;
  if (val > 0.75) return 1.0;
  return 0.5;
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
      return { ok: false, status: r.status };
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
    .map((m) => {
      const id = m.model_id;
      return {
        modelId: id,
        name: m.name || id,
        description: m.description || '',
        costFactor: getCostFactorForModel(m),
        supportsMalayalam: isMalayalamCapable(m),
        supportsAudioTags: supportsAudioTagsForId(id),
        supportsStyle: Boolean(m.can_use_style),
        supportsSpeakerBoost: Boolean(m.can_use_speaker_boost),
        supportsLanguageCode: id.includes('flash') || id.includes('turbo') || id.includes('v3') || id.includes('v4'),
        maxCharsPerRequest: m.maximum_text_length_per_request || 5000,
        languagesCount: Array.isArray(m.languages) ? m.languages.length : 0
      };
    });

  const order = [
    'eleven_v4_turbo',
    'eleven_v4',
    'eleven_v3',
    'eleven_v3_conversational',
    'eleven_multilingual_v2',
    'eleven_flash_v2_5',
    'eleven_turbo_v2_5'
  ];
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
  const mapped = raw.map((v) => {
    const labels = v.labels || {};
    return {
      voiceId: v.voice_id,
      name: v.name,
      category: v.category || 'premade',
      accent: labels.accent || '',
      gender: labels.gender || '',
      age: labels.age || '',
      useCase: labels.use_case || '',
      description: v.description || labels.description || '',
      previewUrl: v.preview_url || null,
      labels
    };
  });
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
        totalCharacterLimit: 0,
        totalCharacterCount: 0,
        totalRemainingCredits: 0,
        keyPool: [],
        models: [],
        voices: [],
        message: 'No ElevenLabs API key configured. Add ELEVENLABS_API_KEY in .env.local or Key Pool Manager.'
      });
    }

    // 0-credit server-side voice preview proxy (avoids browser CORS / text/plain MIME issues)
    if (req.query && req.query.action === 'preview') {
      const voiceId = String(req.query.voiceId || '').trim();
      if (!voiceId) {
        return res.status(400).json({ error: 'voiceId is required for preview.' });
      }
      const firstValid = entries.find((e) => e.state.status !== 'invalid') || entries[0];
      const voices = await fetchVoices(firstValid.key).catch(() => []);
      const voiceObj = voices.find((v) => v.voiceId === voiceId);
      if (!voiceObj || !voiceObj.previewUrl) {
        return res.status(404).json({ error: 'No built-in preview URL available for this voice.' });
      }
      try {
        const pr = await fetch(voiceObj.previewUrl);
        if (!pr.ok) {
          return res.status(502).json({ error: `Preview CDN returned HTTP ${pr.status}.` });
        }
        const buf = Buffer.from(await pr.arrayBuffer());
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', String(buf.length));
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.status(200).send(buf);
      } catch (err) {
        return res.status(502).json({ error: `Failed to fetch voice preview: ${err.message}` });
      }
    }

    await Promise.all(entries.map((e) => fetchSubscription(e)));
    const firstValid = entries.find((e) => e.state.status !== 'invalid') || entries[0];

    const [models, voices] = await Promise.all([
      fetchModels(firstValid.key).catch(() => []),
      fetchVoices(firstValid.key).catch(() => [])
    ]);

    const summary = getProviderSummary('elevenlabs', req, { includeExtra: true });
    const validKeys = summary.filter((k) => k.status !== 'invalid' && k.quota);
    const totalCharacterLimit = validKeys.reduce((s, k) => s + (Number(k.quota.limit) || 0), 0);
    const totalCharacterCount = validKeys.reduce((s, k) => s + (Number(k.quota.used) || 0), 0);
    const totalRemainingCredits = validKeys.reduce((s, k) => s + (Number(k.quota.remaining) || 0), 0);
    const anyReady = summary.some((k) => k.status === 'ready');

    return res.status(200).json({
      ok: anyReady,
      configured: true,
      totalCharacterLimit,
      totalCharacterCount,
      totalRemainingCredits,
      keyPool: summary,
      models,
      voices,
      message: anyReady
        ? `ElevenLabs ready · ${totalRemainingCredits.toLocaleString()} / ${totalCharacterLimit.toLocaleString()} credits left.`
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

  const rawText = typeof body.text === 'string' ? body.text.trim() : '';
  if (!rawText) return res.status(400).json({ error: 'Text is required.', code: 'EMPTY_TEXT' });

  const modelId = typeof body.modelId === 'string' && body.modelId.trim()
    ? body.modelId.trim()
    : 'eleven_v4_turbo';
  const voiceId = typeof body.voiceId === 'string' && body.voiceId.trim()
    ? body.voiceId.trim()
    : 'JBFqnCBsd6RMkjVDRZzb';

  const supportsTags = supportsAudioTagsForId(modelId);
  const textToSpeak = supportsTags ? rawText : stripInlineAudioTags(rawText);
  const tagsStripped = !supportsTags && textToSpeak !== rawText;

  const outputFormat = ALLOWED_FORMATS.has(body.outputFormat) ? body.outputFormat : 'mp3_44100_128';
  const costFactor = getCostFactorForModel({ model_id: modelId });
  const estimatedCredits = Math.max(1, Math.ceil(textToSpeak.length * costFactor));
  const autoFailover = body.autoFailover !== false;

  const isV3 = modelId.includes('eleven_v3');
  const rawStability = Number.isFinite(Number(body.stability))
    ? Math.max(0, Math.min(1, Number(body.stability)))
    : 0.5;
  const stability = isV3 ? snapV3Stability(rawStability) : rawStability;
  const similarityBoost = Number.isFinite(Number(body.similarityBoost))
    ? Math.max(0, Math.min(1, Number(body.similarityBoost)))
    : 0.75;

  const baseSettings = { stability, similarity_boost: similarityBoost };
  const fullSettings = { ...baseSettings };

  const rawStyle = Number(body.styleExaggeration ?? body.style);
  if (Number.isFinite(rawStyle) && rawStyle > 0) {
    fullSettings.style = Math.max(0, Math.min(1, rawStyle));
  }
  if (typeof body.useSpeakerBoost === 'boolean') {
    fullSettings.use_speaker_boost = body.useSpeakerBoost;
  }
  const rawSpeed = Number(body.speed);
  if (Number.isFinite(rawSpeed) && rawSpeed >= 0.7 && rawSpeed <= 1.2 && Math.abs(rawSpeed - 1) > 0.01) {
    fullSettings.speed = rawSpeed;
  }

  const buildPayload = (useMinimal = false) => {
    const p = {
      text: textToSpeak,
      model_id: modelId,
      voice_settings: useMinimal ? baseSettings : fullSettings
    };
    if (!useMinimal) {
      if (typeof body.languageCode === 'string' && body.languageCode.trim() && body.languageCode !== 'auto') {
        p.language_code = body.languageCode.trim();
      }
      if (['auto', 'on', 'off'].includes(body.applyTextNormalization)) {
        p.apply_text_normalization = body.applyTextNormalization;
      }
      const parsedSeed = Number(body.seed);
      if (body.seed !== '' && body.seed !== null && body.seed !== undefined && Number.isInteger(parsedSeed) && parsedSeed >= 0) {
        p.seed = parsedSeed;
      }
    }
    return p;
  };

  const outcome = await runWithProviderPool(
    'elevenlabs',
    req,
    async ({ key, state }) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 50000);
      try {
        const url = `${EL_BASE}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${encodeURIComponent(outputFormat)}`;
        let elRes = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'xi-api-key': key },
          body: JSON.stringify(buildPayload(false)),
          signal: controller.signal
        });

        // Graceful fallback retry if an optional parameter is unsupported by this specific model
        if (elRes.status === 400) {
          elRes = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'xi-api-key': key },
            body: JSON.stringify(buildPayload(true)),
            signal: controller.signal
          });
        }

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

        const rawBuf = Buffer.from(await elRes.arrayBuffer());
        const finalBuf = outputFormat === 'pcm_24000' ? wrapPcmToWav(rawBuf, 24000) : rawBuf;
        const contentType = outputFormat === 'pcm_24000'
          ? 'audio/wav'
          : (elRes.headers.get('content-type') || 'audio/mpeg');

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
          audioBuf: finalBuf,
          overallCredits: state.quota ? state.quota.limit : null,
          remainingCredits: state.quota ? state.quota.remaining : null,
          contentType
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
  if (tagsStripped) {
    res.setHeader('X-Tags-Stripped', 'true');
  }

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

  if (Number.isFinite(outcome.overallCredits)) {
    res.setHeader('X-Overall-Credits', String(outcome.overallCredits));
  }
  if (Number.isFinite(outcome.remainingCredits)) {
    res.setHeader('X-Remaining-Credits', String(outcome.remainingCredits));
  }
  res.setHeader('Content-Type', outcome.contentType || 'audio/mpeg');
  res.setHeader('Content-Length', String(outcome.audioBuf.length));
  return res.status(200).send(outcome.audioBuf);
};
