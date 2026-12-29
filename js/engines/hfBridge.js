export async function checkHfStatus() {
  const res = await fetch('/api/hf?action=status', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store'
  });
  if (!res.ok) {
    throw new Error(`HF status check failed (HTTP ${res.status}).`);
  }
  return res.json();
}

export async function synthesizeHfBridge({
  engine,
  text,
  language = 'en',
  refAudioBase64 = '',
  refAudioMime = '',
  refText = '',
  speed = 1,
  exaggeration = 0.5,
  signal
}) {
  const res = await fetch('/api/hf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      engine,
      text,
      language,
      refAudioBase64: refAudioBase64 || undefined,
      refAudioMime: refAudioMime || undefined,
      refText: refText || undefined,
      speed,
      exaggeration
    }),
    signal
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    const err = new Error((errJson && errJson.error) || `HF Bridge HTTP ${res.status}`);
    err.status = res.status;
    err.bridgeStatus = (errJson && errJson.status) || 'space-unavailable';
    err.details = (errJson && errJson.details) || '';
    err.spaceUrl = (errJson && errJson.spaceUrl) || '';
    throw err;
  }

  return {
    blob: await res.blob(),
    spokenText: text,
    activeModel: res.headers.get('X-HF-Space') || engine,
    provider: 'huggingface'
  };
}
