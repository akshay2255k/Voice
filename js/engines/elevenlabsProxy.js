function buildExtraHeaders(extraKeys = []) {
  const headers = {};
  if (Array.isArray(extraKeys) && extraKeys.length > 0) {
    headers['x-extra-elevenlabs-keys'] = JSON.stringify(extraKeys);
  }
  return headers;
}

export async function fetchElevenLabsInfo({ extraKeys = [] } = {}) {
  const res = await fetch('/api/elevenlabs?action=info', {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      ...buildExtraHeaders(extraKeys)
    },
    cache: 'no-store'
  });
  if (!res.ok) {
    throw new Error(`ElevenLabs info failed (HTTP ${res.status})`);
  }
  return res.json();
}

export async function synthesizeElevenLabs(
  {
    text,
    voiceId,
    modelId = 'eleven_v4_turbo',
    stability = 0.5,
    similarityBoost = 0.75,
    styleExaggeration = 0,
    useSpeakerBoost = true,
    speed = 1,
    outputFormat = 'mp3_44100_128',
    languageCode = 'auto',
    applyTextNormalization = 'auto',
    seed = '',
    autoFailover = true,
    extraKeys = []
  },
  signal
) {
  const res = await fetch('/api/elevenlabs', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildExtraHeaders(extraKeys)
    },
    body: JSON.stringify({
      text,
      voiceId,
      modelId,
      stability,
      similarityBoost,
      styleExaggeration,
      useSpeakerBoost,
      speed,
      outputFormat,
      languageCode,
      applyTextNormalization,
      seed,
      autoFailover
    }),
    signal
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    const err = new Error((errJson && errJson.error) || `ElevenLabs HTTP ${res.status}`);
    err.status = res.status;
    err.code = (errJson && errJson.code) || 'ELEVENLABS_ERROR';
    err.details = (errJson && errJson.details) || '';
    err.keySlot = res.headers.get('X-Key-Slot') || (errJson && errJson.keySlot) || '';
    const ra = res.headers.get('Retry-After');
    if (ra && Number.isFinite(Number(ra))) {
      err.retryAfterSec = Math.max(1, Math.ceil(Number(ra)));
    } else if (errJson && errJson.retryAfterSec) {
      err.retryAfterSec = Number(errJson.retryAfterSec);
    }
    throw err;
  }

  const remainingHeader = res.headers.get('X-Remaining-Credits');
  return {
    blob: await res.blob(),
    spokenText: text,
    activeModel: res.headers.get('X-ElevenLabs-Model') || modelId,
    keySlot: res.headers.get('X-Key-Slot') || '',
    keyFailovers: Number(res.headers.get('X-Key-Failovers') || 0),
    creditsUsed: Number(res.headers.get('X-Credits-Used-Estimate') || 0),
    remainingCredits: remainingHeader !== null ? Number(remainingHeader) : null
  };
}
