'use strict';

const HF_SPACES = {
  indicf5: {
    repo: 'ai4bharat/IndicF5',
    defaultHost: 'https://ai4bharat-indicf5.hf.space',
    label: 'IndicF5 (Malayalam & Indic)'
  },
  'f5-tts': {
    repo: 'mrfakename/E2-F5-TTS',
    defaultHost: 'https://mrfakename-e2-f5-tts.hf.space',
    label: 'F5-TTS (English)'
  },
  chatterbox: {
    repo: 'ResembleAI/Chatterbox',
    defaultHost: 'https://resembleai-chatterbox.hf.space',
    label: 'Chatterbox (Expressive English)'
  }
};

function getHfToken() {
  return (process.env.HF_TOKEN || '').trim();
}

function maskToken(raw) {
  if (!raw || raw.length < 4) return 'none';
  return `…${raw.slice(-4)}`;
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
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

async function checkHfWhoami(token) {
  if (!token) {
    return { configured: false, masked: 'none', ready: false, username: null, error: 'HF_TOKEN not configured.' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const r = await fetch('https://huggingface.co/api/whoami-v2', {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal
    });
    clearTimeout(timer);
    const d = await r.json().catch(() => null);
    if (!r.ok) {
      return {
        configured: true,
        masked: maskToken(token),
        ready: false,
        username: null,
        statusCode: r.status,
        error: `HF auth returned HTTP ${r.status}.`
      };
    }
    return {
      configured: true,
      masked: maskToken(token),
      ready: true,
      username: (d && (d.name || d.fullname)) || 'authenticated',
      statusCode: 200
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      configured: true,
      masked: maskToken(token),
      ready: false,
      username: null,
      error: err && err.name === 'AbortError' ? 'HF auth check timed out.' : err.message
    };
  }
}

async function probeSpace(id, meta, token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  try {
    const r = await fetch(`https://huggingface.co/api/spaces/${meta.repo}`, { headers });
    const d = await r.json().catch(() => null);
    const stage = (d && d.runtime && d.runtime.stage) || 'UNKNOWN';
    const host = (d && d.host) || meta.defaultHost;
    return {
      id,
      repo: meta.repo,
      label: meta.label,
      stage,
      running: stage === 'RUNNING',
      host,
      spaceUrl: `https://huggingface.co/spaces/${meta.repo}`
    };
  } catch (err) {
    return {
      id,
      repo: meta.repo,
      label: meta.label,
      stage: 'UNREACHABLE',
      running: false,
      host: meta.defaultHost,
      spaceUrl: `https://huggingface.co/spaces/${meta.repo}`,
      error: err.message
    };
  }
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const token = getHfToken();

  if (req.method === 'GET') {
    const auth = await checkHfWhoami(token);
    const spaces = {};
    for (const [id, meta] of Object.entries(HF_SPACES)) {
      spaces[id] = await probeSpace(id, meta, token);
    }
    return res.status(200).json({
      ok: auth.ready,
      auth,
      spaces
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Only GET and POST /api/hf are allowed.' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (_) {
    return res.status(400).json({ error: 'Invalid JSON body.', code: 'INVALID_JSON' });
  }

  const engine = String(body.engine || '').toLowerCase().trim();
  const meta = HF_SPACES[engine];
  if (!meta) {
    return res.status(400).json({
      error: `Unknown HF bridge engine "${engine}".`,
      code: 'UNKNOWN_ENGINE'
    });
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    return res.status(400).json({ error: 'Text is required.', code: 'EMPTY_TEXT' });
  }

  const spaceInfo = await probeSpace(engine, meta, token);
  if (!spaceInfo.running) {
    return res.status(503).json({
      status: spaceInfo.stage === 'SLEEPING' ? 'space-sleeping' : 'space-unavailable',
      error: `${meta.label} Space is currently ${spaceInfo.stage}.`,
      spaceUrl: spaceInfo.spaceUrl,
      details: `Open ${spaceInfo.spaceUrl} in your browser to wake the Space, then retry.`
    });
  }

  // Attempt Gradio API discovery cleanly (no stale hardcoded route guesses)
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  let endpoint = null;
  try {
    const infoRes = await fetch(`${spaceInfo.host}/gradio_api/info`, { headers });
    if (infoRes.ok) {
      const info = await infoRes.json();
      const named = (info && info.named_endpoints) || {};
      const keys = Object.keys(named);
      endpoint =
        keys.find((k) => /synthesize|generate|infer|predict|tts/i.test(k)) ||
        keys[0] ||
        null;
    }
  } catch (_) {
    endpoint = null;
  }

  if (!endpoint) {
    return res.status(503).json({
      status: 'space-queue',
      error: `${meta.label} Space is running, but its Gradio API schema is protected or busy on ZeroGPU.`,
      spaceUrl: spaceInfo.spaceUrl,
      details: `Use the live Space directly at ${spaceInfo.spaceUrl} or switch to Gemini TTS / Kokoro-82M / Groq TTS.`
    });
  }

  // Return a clear actionable notice when reference audio cloning is required by IndicF5/F5-TTS
  if ((engine === 'indicf5' || engine === 'f5-tts') && !body.refAudioBase64) {
    return res.status(400).json({
      status: 'missing-ref-audio',
      error: `${meta.label} requires a short 5–15s reference audio clip (plus optional reference transcript) for voice cloning.`,
      spaceUrl: spaceInfo.spaceUrl
    });
  }

  try {
    const fnName = endpoint.replace(/^\/+/, '');
    const callUrl = `${spaceInfo.host}/gradio_api/call/${fnName}`;
    const callData =
      engine === 'chatterbox'
        ? [text, null, Number(body.exaggeration) || 0.5, 0.8, 0, 0.5]
        : [text, null, body.refText || ''];

    const callRes = await fetch(callUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers
      },
      body: JSON.stringify({ data: callData })
    });

    if (!callRes.ok) {
      const isQueue = callRes.status === 429 || callRes.status === 503;
      return res.status(callRes.status).json({
        status: isQueue ? 'space-queue' : 'space-unavailable',
        error: `${meta.label} Gradio API returned HTTP ${callRes.status}.`,
        spaceUrl: spaceInfo.spaceUrl,
        details: `Public ZeroGPU Spaces may require direct upload or queue wait at ${spaceInfo.spaceUrl}.`
      });
    }

    const callJson = await callRes.json().catch(() => null);
    const eventId = callJson && callJson.event_id;
    if (!eventId) {
      return res.status(503).json({
        status: 'space-queue',
        error: `${meta.label} did not return a Gradio event_id.`,
        spaceUrl: spaceInfo.spaceUrl
      });
    }

    // Stream single result event (up to 25s)
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    const evtRes = await fetch(`${callUrl}/${encodeURIComponent(eventId)}`, {
      headers,
      signal: controller.signal
    });
    const evtText = await evtRes.text();
    clearTimeout(timer);

    const match = evtText.match(/data:\s*(\[[\s\S]*?\])\s*$/m);
    if (!match) {
      return res.status(503).json({
        status: 'space-queue',
        error: `${meta.label} is still queued or did not return audio within 25s.`,
        spaceUrl: spaceInfo.spaceUrl
      });
    }

    const outArr = JSON.parse(match[1]);
    const audioObj = outArr && outArr[0];
    const audioUrl =
      (audioObj && typeof audioObj === 'object' && audioObj.url) ||
      (typeof audioObj === 'string' && audioObj.startsWith('http') ? audioObj : null);

    if (!audioUrl) {
      return res.status(503).json({
        status: 'space-unavailable',
        error: `${meta.label} returned an unexpected payload format.`,
        spaceUrl: spaceInfo.spaceUrl
      });
    }

    const audioFetch = await fetch(audioUrl, { headers });
    if (!audioFetch.ok) {
      return res.status(502).json({
        status: 'space-unavailable',
        error: `Failed to download generated audio from ${meta.label}.`,
        spaceUrl: spaceInfo.spaceUrl
      });
    }

    const buf = Buffer.from(await audioFetch.arrayBuffer());
    const ct = audioFetch.headers.get('content-type') || 'audio/wav';
    res.setHeader('Content-Type', ct);
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('X-TTS-Provider', 'huggingface');
    res.setHeader('X-HF-Space', meta.repo);
    return res.status(200).send(buf);
  } catch (err) {
    const isAbort = err && err.name === 'AbortError';
    return res.status(isAbort ? 504 : 503).json({
      status: isAbort ? 'space-queue' : 'space-unavailable',
      error: isAbort
        ? `${meta.label} timed out waiting in ZeroGPU queue.`
        : `${meta.label} bridge error: ${err.message}`,
      spaceUrl: spaceInfo.spaceUrl
    });
  }
};
