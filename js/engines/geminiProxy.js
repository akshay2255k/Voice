function decodeBase64Utf8(b64) {
  if (!b64) return '';
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch (_) {
    return '';
  }
}

function buildExtraKeyHeaders(extraKeys = {}, legacyList = []) {
  const headers = {};
  if (Array.isArray(extraKeys)) {
    if (extraKeys.length > 0) headers['x-extra-gemini-keys'] = JSON.stringify(extraKeys);
    return headers;
  }
  const map = {
    gemini: 'x-extra-gemini-keys',
    elevenlabs: 'x-extra-elevenlabs-keys',
    groq: 'x-extra-groq-keys',
    hf: 'x-extra-hf-keys'
  };
  for (const [p, h] of Object.entries(map)) {
    const arr = extraKeys && extraKeys[p];
    if (Array.isArray(arr) && arr.length > 0) {
      headers[h] = JSON.stringify(arr);
    }
  }
  if (!headers['x-extra-gemini-keys'] && Array.isArray(legacyList) && legacyList.length > 0) {
    headers['x-extra-gemini-keys'] = JSON.stringify(legacyList);
  }
  return headers;
}

export async function checkHealth({ extraKeys = [], testAll = false } = {}) {
  const url = testAll ? '/api/health?testAll=1' : '/api/health';
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      ...buildExtraKeyHeaders(extraKeys)
    },
    cache: 'no-store'
  });

  if (!response.ok) {
    throw new Error(`Health check failed (HTTP ${response.status}).`);
  }
  return response.json();
}

export async function resetKeyCooldowns({ extraKeys = [] } = {}) {
  const response = await fetch('/api/health', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      ...buildExtraKeyHeaders(extraKeys)
    },
    cache: 'no-store'
  });
  if (!response.ok) {
    throw new Error(`Reset cooldowns failed (HTTP ${response.status}).`);
  }
  return response.json();
}

export async function analyzeScript(
  {
    text,
    language = 'ml',
    targetChunkChars,
    expandPhonetics = true,
    autoTransliterate = true,
    brain = 'auto'
  },
  { extraKeys = [], signal } = {}
) {
  const response = await fetch('/api/analyze', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildExtraKeyHeaders(extraKeys)
    },
    body: JSON.stringify({
      text,
      language,
      targetChunkChars,
      expandPhonetics,
      autoTransliterate,
      brain
    }),
    signal
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const err = new Error((data && data.error) || `Director analysis failed (HTTP ${response.status}).`);
    err.status = response.status;
    err.code = (data && data.code) || 'ANALYZE_ERROR';
    err.details = (data && data.details) || '';
    throw err;
  }

  return data;
}

export const CLIENT_CHUNK_TIMEOUT_MS = 75000;

export async function synthesizeChunk(
  {
    text,
    language = 'ml',
    autoTransliterate = true,
    autoFailover = true,
    allowModelFallback = false,
    voice = 'Kore',
    style = '',
    model = '',
    extraKeys = []
  },
  signal,
  timeoutMs = CLIENT_CHUNK_TIMEOUT_MS
) {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      const abortErr = new Error('Cancelled by user.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response;
  try {
    response = await fetch('/api/tts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...buildExtraKeyHeaders(extraKeys)
      },
      body: JSON.stringify({
        text,
        language,
        autoTransliterate,
        autoFailover,
        allowModelFallback,
        voice,
        style,
        model: model || undefined
      }),
      signal: controller.signal
    });
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error(`Chunk timed out on client after ${Math.round(timeoutMs / 1000)}s.`);
      timeoutErr.status = 504;
      timeoutErr.code = 'CLIENT_TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }

  if (!response.ok) {
    let errBody = null;
    try {
      errBody = await response.json();
    } catch (_) {
      errBody = null;
    }

    const msg =
      (errBody && errBody.error) || `TTS request failed (HTTP ${response.status}).`;
    const err = new Error(msg);
    err.status = response.status;
    err.code = (errBody && errBody.code) || 'TTS_ERROR';
    err.details = (errBody && errBody.details) || '';
    err.keySlot = response.headers.get('X-Key-Slot') || (errBody && errBody.keySlot) || '';
    err.ttsModel = response.headers.get('X-TTS-Model') || (errBody && errBody.ttsModel) || '';

    const ra = response.headers.get('Retry-After');
    if (ra && Number.isFinite(Number(ra))) {
      err.retryAfterSec = Math.max(1, Math.min(60, Math.ceil(Number(ra))));
    } else {
      const m = msg.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*s/i);
      if (m) err.retryAfterSec = Math.max(1, Math.min(60, Math.ceil(Number(m[1]))));
    }
    throw err;
  }

  const spokenTextB64 = response.headers.get('X-Spoken-Text-B64') || '';
  const activeModel = response.headers.get('X-TTS-Model') || '';
  const transliterationStatus = response.headers.get('X-Transliteration-Status') || '';
  const keySlot = response.headers.get('X-Key-Slot') || '';
  const keyFailovers = Number(response.headers.get('X-Key-Failovers') || 0);
  const appliedStyle = response.headers.get('X-Applied-Style') || '';
  const styleMode = response.headers.get('X-Style-Mode') || '';
  const styleNotice = response.headers.get('X-Style-Notice') || '';
  const spokenText = decodeBase64Utf8(spokenTextB64) || text;
  const blob = await response.blob();

  return {
    blob,
    spokenText,
    activeModel,
    transliterationStatus,
    keySlot,
    keyFailovers,
    appliedStyle,
    styleMode,
    styleNotice
  };
}
