'use strict';

const { runWithKeyPool, getPoolEntries } = require('./_lib/keyPool');

const DEFAULT_TTS_MODEL = 'gemini-2.5-flash-preview-tts';
const FALLBACK_TTS_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-2.5-flash-preview-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-3.8-flash-tts',
  'gemini-2.5-pro-preview-tts'
];
const DEFAULT_TEXT_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_TEXT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.5-flash'
];
const MAX_TEXT_LENGTH = 2500;
const MAX_STYLE_LENGTH = 160;
const ALLOWED_VOICES = new Set([
  'Kore',
  'Puck',
  'Aoede',
  'Charon',
  'Fenrir',
  'Leda',
  'Orus',
  'Zephyr'
]);
const SAFE_MODEL_REGEX = /^[a-zA-Z0-9._-]+$/;
const MALAYALAM_UNICODE_REGEX = /[\u0D00-\u0D7F]/;

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-extra-gemini-keys');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Spoken-Text-B64, X-TTS-Model, X-Transliteration-Status, X-Key-Slot, X-Key-Failovers, X-No-Audio-Reason, X-Applied-Style, X-Style-Mode, X-Style-Notice, Retry-After, Content-Type'
  );
  res.setHeader('Cache-Control', 'no-store');
}

function sendError(res, status, code, error, details) {
  return res.status(status).json({
    error,
    code,
    details: details || null
  });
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
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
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

function parseSampleRate(mimeType) {
  if (!mimeType || typeof mimeType !== 'string') return 24000;
  const match = mimeType.match(/rate\s*=\s*(\d+)/i);
  if (!match) return 24000;
  const rate = Number.parseInt(match[1], 10);
  return Number.isFinite(rate) && rate >= 8000 && rate <= 96000 ? rate : 24000;
}

function wrapPcmToWav(pcmBuffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);

  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);

  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

async function transliterateManglish(req, textModel, text, autoFailover) {
  const prompt = [
    'Convert the following Manglish (Malayalam written in English/Latin letters) into natural, accurate Malayalam Unicode script.',
    'Rules:',
    '- Preserve punctuation, numbers, and line breaks.',
    '- Keep common English technical terms, product names, and brand names natural (either in English or standard Malayalam phonetic spelling where appropriate for natural speech).',
    '- Output ONLY the converted Malayalam Unicode text with no quotes, no markdown, no explanations, and no extra commentary.',
    '',
    'Text:',
    text
  ].join('\n');

  const candidates = [];
  for (const m of [textModel, ...FALLBACK_TEXT_MODELS]) {
    if (m && SAFE_MODEL_REGEX.test(m) && !candidates.includes(m)) {
      candidates.push(m);
    }
  }

  let lastStatus = 'error';

  for (const candidateModel of candidates) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent`;

    const outcome = await runWithKeyPool(
      req,
      async ({ key }) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': key
            },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { temperature: 0.1 }
            }),
            signal: controller.signal
          });
          clearTimeout(timeout);

          if (!response.ok) {
            const data = await response.json().catch(() => null);
            return {
              ok: false,
              status: response.status,
              headers: response.headers,
              errorMessage: (data && data.error && data.error.message) || `HTTP ${response.status}`
            };
          }

          const data = await response.json();
          const parts =
            data &&
            data.candidates &&
            data.candidates[0] &&
            data.candidates[0].content &&
            Array.isArray(data.candidates[0].content.parts)
              ? data.candidates[0].content.parts
              : [];

          const converted = parts
            .filter((p) => p && p.thought !== true && typeof p.text === 'string')
            .map((p) => p.text)
            .join('')
            .trim()
            .replace(/^```[\w-]*\s*|\s*```$/g, '')
            .replace(/^["'“”]+|["'“”]+$/g, '')
            .trim();

          return { ok: true, status: 200, converted };
        } catch (err) {
          clearTimeout(timeout);
          return {
            ok: false,
            status: err && err.name === 'AbortError' ? 504 : 502,
            errorMessage: err && err.name === 'AbortError' ? 'timeout' : 'network'
          };
        }
      },
      { autoFailover, modelId: candidateModel }
    );

    if (outcome.ok && outcome.converted) {
      return { text: outcome.converted, status: 'converted' };
    }
    if (outcome.ok && !outcome.converted) {
      lastStatus = 'empty';
      continue;
    }

    lastStatus = String(outcome.status || 'error');
    if ([400, 404, 429, 500, 502, 503, 504].includes(outcome.status)) {
      continue;
    }
    break;
  }

  return { text, status: `fallback-${lastStatus}` };
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST /api/tts is allowed.');
  }

  if (getPoolEntries(req, { includeExtra: true }).length === 0) {
    return sendError(
      res,
      500,
      'MISSING_API_KEY',
      'Server is missing GEMINI_API_KEY.',
      'Add GEMINI_API_KEY / GEMINI_API_KEYS to .env.local or Vercel Environment Variables, or add local keys in Key Pool Manager.'
    );
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (_) {
    return sendError(res, 400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }

  const rawText = typeof body.text === 'string' ? body.text.trim() : '';
  if (!rawText) {
    return sendError(res, 400, 'EMPTY_TEXT', 'Text is required.');
  }
  if (rawText.length > MAX_TEXT_LENGTH) {
    return sendError(
      res,
      400,
      'TEXT_TOO_LONG',
      `Text exceeds the maximum of ${MAX_TEXT_LENGTH} characters per request chunk.`
    );
  }

  const language = body.language === 'en' ? 'en' : 'ml';
  const autoTransliterate = body.autoTransliterate !== false;
  const autoFailover = body.autoFailover !== false;
  const requestedVoice = typeof body.voice === 'string' ? body.voice.trim() : 'Kore';
  const voice = ALLOWED_VOICES.has(requestedVoice) ? requestedVoice : 'Kore';
  const style =
    typeof body.style === 'string' ? body.style.trim().slice(0, MAX_STYLE_LENGTH) : '';

  const defaultTtsModel = (process.env.GEMINI_TTS_MODEL || DEFAULT_TTS_MODEL).trim();
  const textModel = (process.env.GEMINI_TEXT_MODEL || DEFAULT_TEXT_MODEL).trim();
  // Default allowModelFallback to FALSE to prevent mixing timbres across chunks in the same job.
  const allowModelFallback = body.allowModelFallback === true;
  let ttsModel = defaultTtsModel;

  if (typeof body.model === 'string') {
    const candidate = body.model.trim();
    if (candidate && SAFE_MODEL_REGEX.test(candidate) && candidate.toLowerCase().includes('tts')) {
      ttsModel = candidate;
    }
  }

  const ttsModelCandidates = [ttsModel];
  if (allowModelFallback) {
    for (const m of FALLBACK_TTS_MODELS) {
      if (!ttsModelCandidates.includes(m)) {
        ttsModelCandidates.push(m);
      }
    }
  }

  let spokenText = rawText;
  let transliterationStatus = 'skipped-en';
  if (language === 'ml') {
    if (!autoTransliterate) {
      transliterationStatus = 'disabled';
    } else if (MALAYALAM_UNICODE_REGEX.test(rawText)) {
      transliterationStatus = 'skipped-already-ml';
    } else {
      const tr = await transliterateManglish(req, textModel, rawText, autoFailover);
      spokenText = tr.text;
      transliterationStatus = tr.status;
    }
  }

// Verified via live Groq Whisper (whisper-large-v3-turbo) transcription audit on Malayalam text:
// - Long English sentences ("Say in an ... tone:", "Speak energetically:") LEAK into spoken audio.
// - systemInstruction returns HTTP 500 on 2.5-flash and HTTP 400 on 3.8-flash-lite.
// - Short inline bracket tags ([excited], [warm], etc.) PASSED with ZERO leaked words across all 3 tested models!
const MODEL_STYLE_STRATEGY = {
  'gemini-2.5-flash-preview-tts': 'inline-tag',
  'gemini-3.8-flash-tts': 'inline-tag',
  'gemini-3.8-flash-lite-tts': 'inline-tag',
  'gemini-2.5-pro-preview-tts': 'pure-text-safe',
  'gemini-3.1-flash-tts-preview': 'pure-text-safe'
};

function mapStyleToSafeBracketTag(style) {
  const s = String(style || '').toLowerCase();
  if (!s) return '';
  if (/energetic|storyteller|hype|reel|fast|excited|cheerful/.test(s)) return '[excited]';
  if (/whisper|soft|sad|emotional|heartfelt/.test(s)) return '[whispers]';
  if (/dramatic|suspense|thriller|trailer|cinematic|deep/.test(s)) return '[dramatic]';
  if (/serious|warning|cautionary|authoritative|news|anchor/.test(s)) return '[serious]';
  if (/witty|playful|charismatic/.test(s)) return '[playful]';
  if (/motivational|bold|confident/.test(s)) return '[confident]';
  if (/curious|podcast|engaging/.test(s)) return '[curious]';
  if (/calm|documentary/.test(s)) return '[calm]';
  if (/warm|friendly|teacher|conversational|tutorial|crisp/.test(s)) return '[warm]';
  return '[expressive]';
}

function buildStylePrompt(spokenText, style, modelId) {
  const clean = typeof style === 'string' ? style.trim() : '';
  if (!clean) {
    return {
      prompt: spokenText,
      appliedStyle: 'none',
      styleMode: 'pure-text-safe',
      styleNotice: ''
    };
  }
  const strategy = MODEL_STYLE_STRATEGY[modelId] || 'pure-text-safe';
  if (strategy === 'inline-tag') {
    const tag = mapStyleToSafeBracketTag(clean);
    return {
      prompt: `${tag} ${spokenText}`,
      appliedStyle: tag,
      styleMode: 'inline-tag',
      styleNotice: ''
    };
  }
  return {
    prompt: spokenText,
    appliedStyle: 'none',
    styleMode: 'pure-text-safe',
    styleNotice: `Pure Malayalam safety mode on ${modelId} — style prose bypassed to avoid spoken leak.`
  };
}

  const {
    prompt: promptText,
    appliedStyle,
    styleMode,
    styleNotice
  } = buildStylePrompt(spokenText, style, ttsModel);
  // Minimal pure-text retry ONLY if Gemini 400s claiming it "tried to generate text" on a question:
  const questionRetryBase = spokenText.replace(/\?+/g, '.').trim() || spokenText;
  const questionRetryText = buildStylePrompt(questionRetryBase, style, ttsModel).prompt;

  const extractInlineAudio = (result) => {
    const candidates = Array.isArray(result && result.candidates) ? result.candidates : [];
    for (const candidate of candidates) {
      const parts =
        candidate && candidate.content && Array.isArray(candidate.content.parts)
          ? candidate.content.parts
          : [];
      for (const part of parts) {
        if (part && part.inlineData && part.inlineData.data) {
          return part.inlineData;
        }
      }
    }
    return null;
  };

  const describeNoAudio = (result) => {
    const candidates = Array.isArray(result && result.candidates) ? result.candidates : [];
    const c0 = candidates[0] || null;
    const parts =
      c0 && c0.content && Array.isArray(c0.content.parts) ? c0.content.parts : [];
    const blockReason =
      (result && result.promptFeedback && result.promptFeedback.blockReason) || '';
    const finishReason = (c0 && c0.finishReason) || '';
    const partTypes = parts
      .map((p) => (p && p.inlineData ? 'inlineData' : p && typeof p.text === 'string' ? 'text' : 'other'))
      .join(',');
    const textSnippet = parts
      .filter((p) => p && typeof p.text === 'string')
      .map((p) => p.text.replace(/\s+/g, ' ').trim())
      .join(' ')
      .slice(0, 120);
    return {
      short: [
        finishReason ? `finish=${finishReason}` : '',
        blockReason ? `block=${blockReason}` : '',
        `candidates=${candidates.length}`,
        `parts=${parts.length}${partTypes ? `(${partTypes})` : ''}`
      ]
        .filter(Boolean)
        .join(' '),
      details: textSnippet ? `Model text: "${textSnippet}"` : ''
    };
  };

  const callGeminiTts = async (targetModel, key, textPrompt, signal) => {
    const ttsUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    return fetch(ttsUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: textPrompt }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice }
            }
          }
        }
      }),
      signal
    });
  };

  let poolOutcome = null;
  let activeTtsModel = ttsModel;
  let totalFailovers = 0;
  let lastNoAudioReason = '';

  for (const candidateModel of ttsModelCandidates) {
    activeTtsModel = candidateModel;
    poolOutcome = await runWithKeyPool(
      req,
      async ({ key }) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 55000);
        try {
          let ttsResponse = await callGeminiTts(candidateModel, key, promptText, controller.signal);
          let errPayload = null;

          if (!ttsResponse.ok && ttsResponse.status === 400) {
            errPayload = await ttsResponse.json().catch(() => null);
            const firstMsg = (errPayload && errPayload.error && errPayload.error.message) || '';
            const lowerMsg = firstMsg.toLowerCase();
            if (
              lowerMsg.includes('tried to generate text') ||
              lowerMsg.includes('only be used for tts')
            ) {
              // Retry once with pure text (trailing '?' softened to '.' so it stays 100% pure Malayalam with zero meta-instructions)
              ttsResponse = await callGeminiTts(candidateModel, key, questionRetryText, controller.signal);
              errPayload = null;
            }
          }

          if (!ttsResponse.ok) {
            clearTimeout(timeout);
            if (!errPayload) {
              errPayload = await ttsResponse.json().catch(() => null);
            }
            const apiMessage =
              (errPayload && errPayload.error && errPayload.error.message) ||
              `Upstream Gemini API error (HTTP ${ttsResponse.status}).`;
            return {
              ok: false,
              status: ttsResponse.status,
              headers: ttsResponse.headers,
              errorMessage: apiMessage
            };
          }

          let result = await ttsResponse.json();
          let audioData = extractInlineAudio(result);

          // Automatic in-request retry on HTTP 200 without audio (pure text only)
          if (!audioData) {
            const retryRes = await callGeminiTts(candidateModel, key, questionRetryText, controller.signal);
            if (retryRes.ok) {
              result = await retryRes.json();
              audioData = extractInlineAudio(result);
            }
          }

          clearTimeout(timeout);

          if (!audioData) {
            const diag = describeNoAudio(result);
            lastNoAudioReason = diag.short;
            return {
              ok: false,
              status: 502,
              code: 'NO_AUDIO_DATA',
              noAudioReason: diag.short,
              errorMessage: `Gemini responded without audio data (${diag.short}).`,
              details: diag.details || 'Model returned no inlineData audio on both attempts.'
            };
          }

          return { ok: true, status: 200, result, inlineData: audioData };
        } catch (err) {
          clearTimeout(timeout);
          const isAbort = err && err.name === 'AbortError';
          return {
            ok: false,
            status: isAbort ? 504 : 502,
            code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
            errorMessage: isAbort
              ? 'Gemini TTS request timed out.'
              : 'Failed to connect to Gemini TTS API.'
          };
        }
      },
      { autoFailover, modelId: candidateModel }
    );

    totalFailovers += poolOutcome.failovers || 0;
    if (poolOutcome.ok) {
      break;
    }

    // Try next fallback TTS model on 429/503/404 OR NO_AUDIO_DATA (keeps voiceName strictly locked!)
    if ([429, 503, 404].includes(poolOutcome.status) || poolOutcome.code === 'NO_AUDIO_DATA') {
      continue;
    }
    break;
  }

  const rawRetryAfter = Number(poolOutcome && poolOutcome.retryAfterSec);
  const retryAfterSec =
    Number.isFinite(rawRetryAfter) && rawRetryAfter > 0
      ? Math.max(1, Math.min(120, Math.ceil(rawRetryAfter)))
      : 0;

  ttsModel = activeTtsModel;
  res.setHeader('X-Key-Slot', (poolOutcome && poolOutcome.keySlot) || 'none');
  res.setHeader('X-Key-Failovers', String(totalFailovers));
  res.setHeader('X-TTS-Model', ttsModel);
  res.setHeader('X-Applied-Style', appliedStyle);
  res.setHeader('X-Style-Mode', styleMode);
  if (styleNotice) {
    res.setHeader('X-Style-Notice', styleNotice);
  }
  if (lastNoAudioReason) {
    res.setHeader('X-No-Audio-Reason', lastNoAudioReason);
  }

  if (!poolOutcome || !poolOutcome.ok) {
    const status = (poolOutcome && poolOutcome.status) || 502;
    const msg = (poolOutcome && (poolOutcome.error || poolOutcome.errorMessage)) || 'TTS generation failed.';
    const extraInfo = {
      keySlot: (poolOutcome && poolOutcome.keySlot) || 'none',
      ttsModel,
      failovers: totalFailovers,
      noAudioReason: lastNoAudioReason || undefined,
      retryAfterSec: retryAfterSec || undefined
    };
    if (status === 429 && retryAfterSec > 0) {
      res.setHeader('Retry-After', String(retryAfterSec));
    }
    if (status === 401 || status === 403) {
      return res.status(status).json({
        error: msg,
        code: 'AUTH_ERROR',
        details: (poolOutcome && poolOutcome.details) || 'Check Key Pool Manager.',
        ...extraInfo
      });
    }
    if (status === 404) {
      return res.status(404).json({
        error: `TTS model "${ttsModel}" was not found or is unavailable.`,
        code: 'MODEL_NOT_FOUND',
        details: 'Check /api/health to see availableTtsModels and select another model.',
        ...extraInfo
      });
    }
    if (status === 429) {
      return res.status(429).json({
        error: msg,
        code: (poolOutcome && poolOutcome.code) || 'RATE_LIMIT',
        details: (poolOutcome && poolOutcome.details) || 'All tried models/keys hit quota. Add another key or retry shortly.',
        ...extraInfo
      });
    }
    return res.status(status >= 400 ? status : 502).json({
      error: msg,
      code: (poolOutcome && poolOutcome.code) || 'UPSTREAM_ERROR',
      details: (poolOutcome && poolOutcome.details) || null,
      ...extraInfo
    });
  }

  const inlineData = poolOutcome.inlineData || extractInlineAudio(poolOutcome.result);

  if (!inlineData) {
    return sendError(
      res,
      502,
      'NO_AUDIO_DATA',
      'Gemini responded without audio data.',
      'Try rephrasing the text, shortening the chunk, or adjusting the delivery style.'
    );
  }

  const rawMimeType = (inlineData.mimeType || 'audio/wav').toLowerCase();
  const rawBuffer = Buffer.from(inlineData.data, 'base64');

  let finalBuffer = rawBuffer;
  let finalContentType = inlineData.mimeType || 'audio/wav';

  if (rawMimeType.includes('pcm') || rawMimeType.includes('l16')) {
    const sampleRate = parseSampleRate(rawMimeType);
    finalBuffer = wrapPcmToWav(rawBuffer, sampleRate, 1, 16);
    finalContentType = 'audio/wav';
  }

  const spokenTextB64 = Buffer.from(spokenText, 'utf8').toString('base64');

  res.setHeader('Content-Type', finalContentType);
  res.setHeader('Content-Length', String(finalBuffer.length));
  res.setHeader('X-Spoken-Text-B64', spokenTextB64);
  res.setHeader('X-TTS-Model', ttsModel);
  res.setHeader('X-Transliteration-Status', transliterationStatus);

  return res.status(200).send(finalBuffer);
};
