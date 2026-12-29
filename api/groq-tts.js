'use strict';

const { getGroqKey, discoverGroqModels } = require('./_lib/groq');

const GROQ_SPEECH_URL = 'https://api.groq.com/openai/v1/audio/speech';
const MAX_TEXT_LENGTH = 1000;
const ORPHEUS_VOICES = ['autumn', 'diana', 'hannah', 'austin', 'daniel', 'troy'];

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-TTS-Model, X-TTS-Provider, X-TTS-Voice, Content-Type'
  );
  res.setHeader('Cache-Control', 'no-store');
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === 'string') {
    return req.body.trim() ? JSON.parse(req.body) : {};
  }
  if (Buffer.isBuffer(req.body)) {
    const str = req.body.toString('utf8').trim();
    return str ? JSON.parse(str) : {};
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Only POST /api/groq-tts is allowed.' });
  }

  const key = getGroqKey();
  if (!key) {
    return res.status(500).json({
      error: 'GROQ_API_KEY is not configured.',
      code: 'MISSING_GROQ_KEY',
      details: 'Add GROQ_API_KEY to .env.local or Vercel Environment Variables.'
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (_) {
    return res.status(400).json({ error: 'Invalid JSON body.', code: 'INVALID_JSON' });
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    return res.status(400).json({ error: 'Text is required.', code: 'EMPTY_TEXT' });
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return res.status(400).json({
      error: `Groq TTS chunk exceeds ${MAX_TEXT_LENGTH} characters.`,
      code: 'TEXT_TOO_LONG'
    });
  }

  const disc = await discoverGroqModels();
  const ttsModels = Array.isArray(disc.availableTtsModels) ? disc.availableTtsModels : [];
  if (ttsModels.length === 0) {
    return res.status(404).json({
      error: 'No TTS model is enabled on this Groq API key.',
      code: 'NO_GROQ_TTS_MODEL',
      details: 'Check console.groq.com/settings/models to enable a speech model (e.g. canopylabs/orpheus-v1-english).'
    });
  }

  let model = typeof body.model === 'string' && ttsModels.includes(body.model.trim())
    ? body.model.trim()
    : ttsModels.includes('canopylabs/orpheus-v1-english')
    ? 'canopylabs/orpheus-v1-english'
    : ttsModels[0];

  const requestedVoice = typeof body.voice === 'string' ? body.voice.trim().toLowerCase() : 'diana';
  const voice = ORPHEUS_VOICES.includes(requestedVoice) ? requestedVoice : 'diana';
  const format = body.response_format === 'mp3' ? 'mp3' : 'wav';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);

  try {
    const groqRes = await fetch(GROQ_SPEECH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify({
        model,
        input: text,
        voice,
        response_format: format
      }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!groqRes.ok) {
      const errData = await groqRes.json().catch(() => null);
      const errMsg = (errData && errData.error && errData.error.message) || `Groq TTS HTTP ${groqRes.status}`;
      const needsTerms = /terms|accept/i.test(errMsg);
      return res.status(groqRes.status).json({
        error: errMsg,
        code: needsTerms ? 'GROQ_TERMS_REQUIRED' : 'GROQ_TTS_ERROR',
        details: needsTerms
          ? `Accept the model terms for "${model}" inside Groq Console (https://console.groq.com/playground?model=${encodeURIComponent(model)}) and retry.`
          : 'Verify the voice/model is enabled on your Groq account.'
      });
    }

    const buf = Buffer.from(await groqRes.arrayBuffer());
    const contentType = groqRes.headers.get('content-type') || (format === 'mp3' ? 'audio/mpeg' : 'audio/wav');

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('X-TTS-Provider', 'groq');
    res.setHeader('X-TTS-Model', model);
    res.setHeader('X-TTS-Voice', voice);
    return res.status(200).send(buf);
  } catch (err) {
    clearTimeout(timer);
    const isAbort = err && err.name === 'AbortError';
    return res.status(isAbort ? 504 : 502).json({
      error: isAbort ? 'Groq TTS request timed out.' : 'Failed to reach Groq TTS API.',
      code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR'
    });
  }
};
