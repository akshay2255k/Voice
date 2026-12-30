'use strict';

const { runWithKeyPool } = require('./_lib/keyPool');
const { getGroqKey, groqChatCompletion } = require('./_lib/groq');

const DEFAULT_TEXT_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_TEXT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.5-flash'
];
const MAX_SCRIPT_CHARS = 20000;
const BATCH_SPLIT_CHARS = 2200;
const HARD_MAX_ML_SCENE_CHARS = 360;
const HARD_MAX_EN_SCENE_CHARS = 750;
const SAFE_MODEL_REGEX = /^[a-zA-Z0-9._-]+$/;
const MALAYALAM_REGEX = /[\u0D00-\u0D7F]/;

const ALLOWED_EMOTIONS = new Set([
  'happy',
  'excited',
  'sad',
  'serious',
  'warm-teacher',
  'curious',
  'calm',
  'urgent',
  'cta'
]);

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-extra-gemini-keys');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Key-Slot, X-Key-Failovers, X-Analyze-Model, Content-Type'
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

function splitIntoBatches(text, maxBatchChars = BATCH_SPLIT_CHARS) {
  if (text.length <= maxBatchChars) return [text];
  const paragraphs = text.split(/\n{2,}/);
  const batches = [];
  let current = '';

  for (const rawP of paragraphs) {
    const p = rawP.trim();
    if (!p) continue;
    if (!current) {
      current = p;
    } else if (current.length + 2 + p.length <= maxBatchChars) {
      current += '\n\n' + p;
    } else {
      batches.push(current);
      current = p;
    }
  }
  if (current.trim()) batches.push(current.trim());
  return batches;
}

function extractJsonObject(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch (_) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch (__) {
        // Fall through to truncated-array recovery
      }
    }

    // Truncated array recovery: extract every complete {...} object inside "chunks": [
    const recovered = [];
    const chunkStart = cleaned.indexOf('[');
    if (chunkStart >= 0) {
      const slice = cleaned.slice(chunkStart + 1);
      let depth = 0;
      let start = -1;
      let inStr = false;
      let escaped = false;
      for (let i = 0; i < slice.length; i++) {
        const ch = slice[i];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\' && inStr) {
          escaped = true;
          continue;
        }
        if (ch === '"') {
          inStr = !inStr;
          continue;
        }
        if (inStr) continue;
        if (ch === '{') {
          if (depth === 0) start = i;
          depth++;
        } else if (ch === '}' && depth > 0) {
          depth--;
          if (depth === 0 && start >= 0) {
            try {
              recovered.push(JSON.parse(slice.slice(start, i + 1)));
            } catch (___) {
              // skip malformed partial object
            }
            start = -1;
          }
        }
      }
    }

    if (recovered.length > 0) {
      return { chunks: recovered };
    }
    throw new Error('Director returned invalid or truncated JSON.');
  }
}

function normalizeChemistryPhonetics(text, language, expandPhonetics) {
  if (!text) return '';
  let out = String(text);

  if (expandPhonetics && (language === 'ml' || MALAYALAM_REGEX.test(out))) {
    out = out
      .replace(/NaHCO[₃3]/g, 'എൻ എ എച്ച് സി ഒ ത്രീ')
      .replace(/\bKOH\b/g, 'കെ ഒ എച്ച്')
      .replace(/H[₂2]S/g, 'എച്ച് ടു എസ്')
      .replace(/CO[₂2]/g, 'സി ഒ ടു')
      .replace(/0\s*[–-]\s*5\s*°\s*C/gi, 'പൂജ്യം മുതൽ അഞ്ച് ഡിഗ്രി സെൽഷ്യസ്');
  } else {
    out = out
      .replace(/₃/g, '3')
      .replace(/₂/g, '2');
  }

  return out;
}

function splitLongSceneText(text, maxChars) {
  const cleaned = String(text || '').trim();
  if (!cleaned || cleaned.length <= maxChars) return [cleaned];

  const pieces = [];
  let current = '';
  const pushCurrent = () => {
    const t = current.trim();
    if (t) pieces.push(t);
    current = '';
  };

  const sentences = cleaned.split(/(?<=[.?!।])\s+/u);
  for (const s of sentences) {
    const sent = s.trim();
    if (!sent) continue;
    if (sent.length <= maxChars) {
      if (!current) current = sent;
      else if (current.length + 1 + sent.length <= maxChars) current += ' ' + sent;
      else {
        pushCurrent();
        current = sent;
      }
    } else {
      const words = sent.split(/\s+/u);
      for (const w of words) {
        if (!w) continue;
        if (!current) current = w;
        else if (current.length + 1 + w.length <= maxChars) current += ' ' + w;
        else {
          pushCurrent();
          current = w;
        }
      }
    }
  }
  pushCurrent();
  return pieces.length > 0 ? pieces : [cleaned];
}

function isDrasticEmotionChange(a, b) {
  if (!a || !b || a === b) return false;
  const calmGroup = new Set(['calm', 'warm-teacher', 'serious', 'curious']);
  const brightGroup = new Set(['happy', 'excited', 'cta']);
  const heavyGroup = new Set(['sad', 'urgent']);
  if (calmGroup.has(a) && calmGroup.has(b)) return false;
  if (brightGroup.has(a) && brightGroup.has(b)) return false;
  if (heavyGroup.has(a) && heavyGroup.has(b)) return false;
  return true;
}

function mergeTinyScenes(chunks) {
  if (!Array.isArray(chunks) || chunks.length <= 1) return chunks || [];
  const merged = [];

  for (const next of chunks) {
    if (!next || !next.text) continue;
    if (merged.length === 0) {
      merged.push({ ...next });
      continue;
    }

    const prev = merged[merged.length - 1];
    const sep = prev.sectionTitle && next.sectionTitle && prev.sectionTitle !== next.sectionTitle
      ? '\n\n'
      : ' ';
    const combinedLen = prev.text.length + sep.length + next.text.length;
    const isMl = MALAYALAM_REGEX.test(prev.text) || MALAYALAM_REGEX.test(next.text);
    const maxLen = isMl ? 380 : 750;
    const drasticShift = isDrasticEmotionChange(prev.emotion, next.emotion);

    // Always merge if combined fits cleanly, unless drastic shift AND prev already substantial (>=140 chars)
    if (combinedLen <= maxLen && !(drasticShift && prev.text.length >= 140)) {
      prev.text = `${prev.text}${sep}${next.text}`.trim();
      prev.pauseAfterMs = Math.max(prev.pauseAfterMs || 260, next.pauseAfterMs || 260);
      if (!prev.sectionTitle && next.sectionTitle) {
        prev.sectionTitle = next.sectionTitle;
      }
      // Keep the emotion/tone of the longer/primary portion
      if (next.text.length > prev.text.length * 0.55) {
        prev.emotion = next.emotion;
        prev.tonePrompt = next.tonePrompt;
      }
    } else {
      merged.push({ ...next });
    }
  }

  return merged;
}

function postProcessChunks(chunks, language, expandPhonetics) {
  const finalChunks = [];
  for (const chunk of chunks) {
    const normalizedText = normalizeChemistryPhonetics(chunk.text, language, expandPhonetics);
    const maxChars = MALAYALAM_REGEX.test(normalizedText)
      ? HARD_MAX_ML_SCENE_CHARS
      : HARD_MAX_EN_SCENE_CHARS;
    const parts = splitLongSceneText(normalizedText, maxChars);
    for (let i = 0; i < parts.length; i++) {
      finalChunks.push({
        text: parts[i],
        emotion: chunk.emotion,
        tonePrompt: chunk.tonePrompt,
        pauseAfterMs: i === parts.length - 1 ? chunk.pauseAfterMs : 220,
        sectionTitle: chunk.sectionTitle
      });
    }
  }
  return mergeTinyScenes(finalChunks);
}

function sanitizeChunk(item) {
  const text = item && typeof item.text === 'string' ? item.text.trim() : '';
  if (!text) return null;

  const rawEmotion =
    item && typeof item.emotion === 'string' ? item.emotion.trim().toLowerCase() : 'calm';
  const emotion = ALLOWED_EMOTIONS.has(rawEmotion) ? rawEmotion : 'calm';

  const tonePrompt =
    item && typeof item.tonePrompt === 'string' && item.tonePrompt.trim()
      ? item.tonePrompt.trim().slice(0, 120)
      : 'natural expressive narration';

  const rawPause = Number(item && item.pauseAfterMs);
  const pauseAfterMs = Number.isFinite(rawPause)
    ? Math.max(120, Math.min(1800, Math.round(rawPause)))
    : 320;

  const sectionTitle =
    item && typeof item.sectionTitle === 'string' ? item.sectionTitle.trim().slice(0, 60) : '';

  return { text, emotion, tonePrompt, pauseAfterMs, sectionTitle };
}

function buildDirectorPrompt({ batchText, language, targetChunkChars, expandPhonetics, autoTransliterate }) {
  const rules = [
    'You are an AI Voice & Emotion Director preparing a narration script for Text-to-Speech synthesis.',
    `IMPORTANT: Group consecutive sentences naturally into cohesive scenes of roughly 260–${targetChunkChars} characters each (for Malayalam) or 600–750 characters (for English). Do NOT split every single sentence into its own tiny scene!`,
    'Remove Markdown syntax (** __ ` # links) and emojis while keeping the spoken meaning intact.',
    expandPhonetics
      ? 'Expand chemical formulas, abbreviations, and numbers naturally for spoken audio (e.g., H₂S -> H 2 S, CO₂ -> C O 2, % -> percent) when helpful for clarity.'
      : 'Normalize subscripts/superscripts like H₂S -> H2S and CO₂ -> CO2 cleanly.',
    language === 'ml' && autoTransliterate
      ? 'Convert any Manglish (Malayalam written in Latin script) into natural Malayalam Unicode script.'
      : 'Keep the original language script accurately.',
    'For each chunk, assign:',
    '- "emotion": strictly one of "happy", "excited", "sad", "serious", "warm-teacher", "curious", "calm", "urgent", "cta"',
    '- "tonePrompt": a concise voice delivery cue (3-8 words, e.g. "warm encouraging teacher")',
    '- "pauseAfterMs": natural pause after this chunk in milliseconds (200 to 900; longer after headings/questions/scene changes)',
    '- "sectionTitle": short optional label (or empty string "")',
    'Output ONLY strict JSON matching this exact schema:',
    '{"chunks":[{"text":"...","emotion":"calm","tonePrompt":"...","pauseAfterMs":320,"sectionTitle":""}]}',
    '',
    'SCRIPT:',
    batchText
  ];
  return rules.join('\n');
}

async function analyzeBatchGroq(batchText, opts) {
  const prompt = buildDirectorPrompt({ batchText, ...opts });
  const outcome = await groqChatCompletion({
    messages: [{ role: 'user', content: prompt }],
    jsonMode: true,
    temperature: 0.2,
    timeoutMs: 35000
  });
  if (!outcome.ok) {
    return {
      ok: false,
      status: outcome.status || 502,
      errorMessage: outcome.error || 'Groq analyze failed.',
      provider: 'groq',
      model: outcome.model || 'groq'
    };
  }
  try {
    const parsed = extractJsonObject(outcome.text);
    const rawChunks = Array.isArray(parsed && parsed.chunks)
      ? parsed.chunks
      : Array.isArray(parsed)
      ? parsed
      : [];
    const chunks = rawChunks.map(sanitizeChunk).filter(Boolean);
    if (chunks.length === 0) {
      return {
        ok: false,
        status: 502,
        errorMessage: 'Groq returned empty chunks array.',
        provider: 'groq',
        model: outcome.model
      };
    }
    return {
      ok: true,
      status: 200,
      chunks,
      provider: 'groq',
      model: outcome.model,
      keySlot: 'Groq',
      failovers: 0
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      errorMessage: err.message,
      provider: 'groq',
      model: outcome.model
    };
  }
}

async function analyzeBatch(req, batchText, opts, modelCandidates, brain = 'auto') {
  const useGroqFirst = (brain === 'groq') || (brain === 'auto' && Boolean(getGroqKey()));
  if (useGroqFirst) {
    const groqRes = await analyzeBatchGroq(batchText, opts);
    if (groqRes.ok || brain === 'groq') {
      return groqRes;
    }
    // Auto mode falls back seamlessly to Gemini on Groq error
  }

  let lastOutcome = null;
  let usedModel = modelCandidates[0];

  for (const candidateModel of modelCandidates) {
    usedModel = candidateModel;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent`;
    const prompt = buildDirectorPrompt({ batchText, ...opts });

    const poolOutcome = await runWithKeyPool(req, async ({ key }) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 50000);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: 'application/json'
            }
          }),
          signal: controller.signal
        });
        clearTimeout(timeout);

        const data = await res.json().catch(() => null);
        if (!res.ok) {
          return {
            ok: false,
            status: res.status,
            headers: res.headers,
            errorMessage: (data && data.error && data.error.message) || `HTTP ${res.status}`
          };
        }

        const parts =
          data &&
          data.candidates &&
          data.candidates[0] &&
          data.candidates[0].content &&
          Array.isArray(data.candidates[0].content.parts)
            ? data.candidates[0].content.parts
            : [];

        const rawJson = parts
          .filter((p) => p && p.thought !== true && typeof p.text === 'string')
          .map((p) => p.text)
          .join('')
          .trim();

        const parsed = extractJsonObject(rawJson);
        const rawChunks = Array.isArray(parsed && parsed.chunks)
          ? parsed.chunks
          : Array.isArray(parsed)
          ? parsed
          : [];
        const chunks = rawChunks.map(sanitizeChunk).filter(Boolean);

        return { ok: true, status: 200, chunks };
      } catch (err) {
        clearTimeout(timeout);
        const isAbort = err && err.name === 'AbortError';
        return {
          ok: false,
          status: isAbort ? 504 : 502,
          errorMessage: isAbort ? 'Director analysis timed out.' : err.message
        };
      }
    }, { modelId: candidateModel });

    lastOutcome = { ...poolOutcome, model: usedModel };
    if (poolOutcome.ok) return lastOutcome;
    if (poolOutcome.status === 404 || poolOutcome.status === 400) {
      continue; // try next fallback text model
    }
    return lastOutcome;
  }

  return lastOutcome;
}

function stripTagsForVerify(s) {
  return String(s || '')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildAutoTagPrompt(text, styleHint = '') {
  return [
    'Insert expressive inline audio tags into the following narration script for Text-to-Speech.',
    'Allowed tags ONLY: [excited], [warm], [curious], [serious], [dramatic], [whispers], [laughs], [sighs], [pause], [calm].',
    'CRITICAL RULES:',
    '- DO NOT translate, rewrite, remove, reorder, or alter ANY single Malayalam or English word, number, or punctuation mark.',
    '- ONLY insert short [tag] markers right before natural emotional shifts or sentence openings.',
    styleHint ? `- Overall delivery vibe hint: ${styleHint}` : '',
    '- Output ONLY the tagged script text with zero markdown fences, quotes, or commentary.',
    '',
    'SCRIPT:',
    text
  ].filter(Boolean).join('\n');
}

function deterministicAutoTag(text) {
  const sentences = text.split(/(?<=[.?!।])\s+/u);
  return sentences
    .map((s, idx) => {
      const t = s.trim();
      if (!t) return '';
      if (t.includes('?')) return `[curious] ${t}`;
      if (t.includes('!')) return `[excited] ${t}`;
      if (idx === 0) return `[warm] ${t}`;
      return t;
    })
    .filter(Boolean)
    .join(' ');
}

async function handleAutoTag(req, res, body) {
  const rawText = typeof body.text === 'string' ? body.text.trim() : '';
  if (!rawText) {
    return sendError(res, 400, 'EMPTY_TEXT', 'Script text is required for auto-tagging.');
  }
  const prompt = buildAutoTagPrompt(rawText, body.style || '');
  const brain = ['auto', 'groq', 'gemini'].includes(body.brain) ? body.brain : 'auto';
  const origNorm = stripTagsForVerify(rawText);

  // Try Groq first (0 ElevenLabs & 0 Gemini credits!)
  if (brain === 'groq' || (brain === 'auto' && getGroqKey())) {
    const gr = await groqChatCompletion({
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1,
      timeoutMs: 25000
    });
    if (gr.ok && gr.text) {
      const cleaned = gr.text.replace(/^```[\w-]*\s*|\s*```$/g, '').trim();
      if (stripTagsForVerify(cleaned) === origNorm) {
        return res.status(200).json({
          ok: true,
          provider: 'groq',
          model: gr.model,
          taggedText: cleaned,
          verbatimVerified: true
        });
      }
      // Graceful verbatim fallback if LLM altered any word
      return res.status(200).json({
        ok: true,
        provider: 'groq-safe-fallback',
        model: gr.model,
        taggedText: deterministicAutoTag(rawText),
        verbatimVerified: true
      });
    }
  }

  // Fallback to Gemini text model
  const configuredModel = (process.env.GEMINI_TEXT_MODEL || DEFAULT_TEXT_MODEL).trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(configuredModel)}:generateContent`;
  const gOut = await runWithKeyPool(req, async ({ key }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.1 }
        }),
        signal: controller.signal
      });
      clearTimeout(timer);
      const d = await r.json().catch(() => null);
      if (!r.ok) return { ok: false, status: r.status, errorMessage: (d && d.error && d.error.message) || `HTTP ${r.status}` };
      const parts = (d && d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
      const text = parts.filter((p) => p && p.thought !== true && typeof p.text === 'string').map((p) => p.text).join('').trim();
      return { ok: true, status: 200, text };
    } catch (e) {
      clearTimeout(timer);
      return { ok: false, status: 502, errorMessage: e.message };
    }
  }, { modelId: configuredModel });

  if (gOut && gOut.ok && gOut.text) {
    const cleaned = gOut.text.replace(/^```[\w-]*\s*|\s*```$/g, '').trim();
    if (stripTagsForVerify(cleaned) === origNorm) {
      return res.status(200).json({
        ok: true,
        provider: 'gemini',
        model: configuredModel,
        taggedText: cleaned,
        verbatimVerified: true
      });
    }
  }

  return res.status(200).json({
    ok: true,
    provider: 'local-safe-fallback',
    model: 'deterministic',
    taggedText: deterministicAutoTag(rawText),
    verbatimVerified: true
  });
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST /api/analyze is allowed.');
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (_) {
    return sendError(res, 400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }

  if (body && body.action === 'auto-tag') {
    return handleAutoTag(req, res, body);
  }

  const rawText = typeof body.text === 'string' ? body.text.trim() : '';
  if (!rawText) {
    return sendError(res, 400, 'EMPTY_TEXT', 'Script text is required.');
  }
  if (rawText.length > MAX_SCRIPT_CHARS) {
    return sendError(
      res,
      400,
      'TEXT_TOO_LONG',
      `Script exceeds maximum of ${MAX_SCRIPT_CHARS.toLocaleString()} characters for analysis.`
    );
  }

  const language = ['ml', 'en', 'auto'].includes(body.language) ? body.language : 'ml';
  const defaultTarget = /[\u0D00-\u0D7F]/.test(rawText) || language === 'ml' ? 400 : 760;
  const requestedTarget = Number(body.targetChunkChars);
  const targetChunkChars = Number.isFinite(requestedTarget)
    ? Math.max(180, Math.min(900, Math.round(requestedTarget)))
    : defaultTarget;
  const expandPhonetics = body.expandPhonetics !== false;
  const autoTransliterate = body.autoTransliterate !== false;
  const brain = ['auto', 'groq', 'gemini'].includes(body.brain) ? body.brain : 'auto';

  const configuredModel = (process.env.GEMINI_TEXT_MODEL || DEFAULT_TEXT_MODEL).trim();
  const modelCandidates = [];
  for (const m of [configuredModel, ...FALLBACK_TEXT_MODELS]) {
    if (m && SAFE_MODEL_REGEX.test(m) && !modelCandidates.includes(m)) {
      modelCandidates.push(m);
    }
  }

  const batches = splitIntoBatches(rawText, BATCH_SPLIT_CHARS);
  const allChunks = [];
  let totalFailovers = 0;
  let lastKeySlot = 'none';
  let lastModel = modelCandidates[0];
  let lastProvider = 'gemini';

  for (const batchText of batches) {
    const outcome = await analyzeBatch(
      req,
      batchText,
      { language, targetChunkChars, expandPhonetics, autoTransliterate },
      modelCandidates,
      brain
    );

    if (outcome.keySlot) lastKeySlot = outcome.keySlot;
    if (Number.isFinite(outcome.failovers)) totalFailovers += outcome.failovers;
    if (outcome.model) lastModel = outcome.model;
    if (outcome.provider) lastProvider = outcome.provider;

    if (!outcome.ok) {
      res.setHeader('X-Key-Slot', lastKeySlot);
      res.setHeader('X-Key-Failovers', String(totalFailovers));
      return sendError(
        res,
        outcome.status || 502,
        outcome.code || 'ANALYZE_ERROR',
        outcome.error || outcome.errorMessage || 'Failed to analyze script.',
        outcome.details || null
      );
    }

    const rawChunks = outcome.chunks || [];
    allChunks.push(...postProcessChunks(rawChunks, language, expandPhonetics));
  }

  const mergedFinalChunks = mergeTinyScenes(allChunks);

  res.setHeader('X-Key-Slot', lastKeySlot);
  res.setHeader('X-Key-Failovers', String(totalFailovers));
  res.setHeader('X-Analyze-Model', lastModel);

  return res.status(200).json({
    ok: true,
    provider: lastProvider,
    model: lastModel,
    keySlot: lastKeySlot,
    failovers: totalFailovers,
    batches: batches.length,
    chunks: mergedFinalChunks
  });
};
