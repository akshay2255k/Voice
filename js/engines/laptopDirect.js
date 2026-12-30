/**
 * Laptop Direct adapter targeting http://localhost:8000.
 * Active right now for edge-tts Local (unlimited fast Malayalam & English neural TTS).
 */
export const DEFAULT_LOCAL_ENDPOINT = 'http://localhost:8010';

export function mapStyleToEdgeProsody(style = '', baseRate = 1) {
  const s = String(style || '').toLowerCase();
  const ratePct = Math.round(((Number(baseRate) || 1) - 1) * 100);
  let r = 0;
  let p = 0;
  if (/hype|reel|fast/.test(s)) { r = 16; p = 5; }
  else if (/energetic|storyteller|excited|cheerful/.test(s)) { r = 9; p = 4; }
  else if (/motivational|bold/.test(s)) { r = 6; p = 3; }
  else if (/playful|witty|charismatic/.test(s)) { r = 5; p = 4; }
  else if (/podcast|conversational|friendly|teacher/.test(s)) { r = 0; p = 2; }
  else if (/tutorial|crisp|news|anchor/.test(s)) { r = 3; p = 0; }
  else if (/trailer|cinematic|deep/.test(s)) { r = -10; p = -8; }
  else if (/dramatic|suspense|thriller/.test(s)) { r = -8; p = -5; }
  else if (/serious|warning|cautionary/.test(s)) { r = -5; p = -4; }
  else if (/emotional|sad|soft|whisper|heartfelt/.test(s)) { r = -9; p = -4; }
  else if (/calm|documentary/.test(s)) { r = -4; p = -2; }

  const totalRate = Math.max(-45, Math.min(60, ratePct + r));
  const totalPitch = Math.max(-30, Math.min(30, p));
  return {
    rate: `${totalRate >= 0 ? '+' : ''}${totalRate}%`,
    pitch: `${totalPitch >= 0 ? '+' : ''}${totalPitch}Hz`
  };
}

export function mapEmotionToEdgeProsody(emotion = 'calm', baseRate = 1) {
  const ratePct = Math.round(((Number(baseRate) || 1) - 1) * 100);
  const map = {
    happy: { r: 6, p: 4 },
    excited: { r: 10, p: 6 },
    sad: { r: -8, p: -4 },
    serious: { r: -4, p: -2 },
    'warm-teacher': { r: -2, p: 2 },
    curious: { r: 2, p: 5 },
    calm: { r: 0, p: 0 },
    urgent: { r: 12, p: 3 },
    cta: { r: 5, p: 4 }
  };
  const adj = map[String(emotion || 'calm').toLowerCase()] || map.calm;
  const totalRate = Math.max(-45, Math.min(60, ratePct + adj.r));
  const totalPitch = Math.max(-30, Math.min(30, adj.p));
  return {
    rate: `${totalRate >= 0 ? '+' : ''}${totalRate}%`,
    pitch: `${totalPitch >= 0 ? '+' : ''}${totalPitch}Hz`
  };
}

export async function checkLocalServer(endpoint = DEFAULT_LOCAL_ENDPOINT) {
  const cleanUrl = (endpoint || DEFAULT_LOCAL_ENDPOINT).trim().replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);

  try {
    const res = await fetch(`${cleanUrl}/health`, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timeout);
    if (!res.ok) return { online: false, endpoint: cleanUrl };
    const data = await res.json().catch(() => null);
    return {
      online: Boolean(data && data.ok),
      endpoint: cleanUrl,
      engine: (data && data.engine) || 'local',
      voicesLoaded: (data && data.voicesLoaded) || 0,
      malayalamVoices: (data && data.malayalamVoices) || [],
      cudaAvailable: Boolean(data && data.cudaAvailable),
      gpuName: (data && data.gpuName) || null,
      vramTotalMb: Number(data && data.vramTotalMb) || 0,
      vramAllocatedMb: Number(data && data.vramAllocatedMb) || 0,
      engines: (data && data.engines) || {},
      data
    };
  } catch (_) {
    clearTimeout(timeout);
    return { online: false, endpoint: cleanUrl };
  }
}

export async function getLocalVoices(endpoint = DEFAULT_LOCAL_ENDPOINT) {
  const cleanUrl = (endpoint || DEFAULT_LOCAL_ENDPOINT).trim().replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/voices`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to fetch local voices (HTTP ${res.status})`);
  const data = await res.json();
  return Array.isArray(data && data.voices) ? data.voices : [];
}

export async function synthesizeEdgeTts({
  text,
  voice = '',
  rate = '+0%',
  pitch = '+0Hz',
  volume = '+0%',
  endpoint = DEFAULT_LOCAL_ENDPOINT,
  signal
}) {
  const cleanUrl = (endpoint || DEFAULT_LOCAL_ENDPOINT).trim().replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, rate, pitch, volume }),
    signal
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    throw new Error((errJson && errJson.error) || `edge-tts Local error (HTTP ${res.status})`);
  }

  const blob = await res.blob();
  const usedVoice = res.headers.get('X-TTS-Voice') || voice;
  return {
    blob,
    spokenText: text,
    activeModel: 'edge-tts-local',
    voice: usedVoice
  };
}

export async function getParlerSpeakers(endpoint = DEFAULT_LOCAL_ENDPOINT) {
  const cleanUrl = (endpoint || DEFAULT_LOCAL_ENDPOINT).trim().replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/voices?engine=indic-parler`, { cache: 'no-store' });
  if (!res.ok) return [];
  const data = await res.json().catch(() => null);
  return Array.isArray(data && data.voices) ? data.voices : [];
}

export async function synthesizeIndicParler({
  text,
  speaker = 'Anjali',
  description = '',
  style = '',
  endpoint = DEFAULT_LOCAL_ENDPOINT,
  signal
}) {
  const cleanUrl = (endpoint || DEFAULT_LOCAL_ENDPOINT).trim().replace(/\/+$/, '');
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 180000);
  const onParentAbort = () => timeoutController.abort();
  if (signal) {
    if (signal.aborted) timeoutController.abort();
    else signal.addEventListener('abort', onParentAbort, { once: true });
  }

  let res;
  try {
    res = await fetch(`${cleanUrl}/tts/indic-parler`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, speaker, description, style }),
      signal: timeoutController.signal
    });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }

  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    throw new Error((errJson && (errJson.error || errJson.detail)) || `Indic Parler-TTS error (HTTP ${res.status})`);
  }

  const blob = await res.blob();
  return {
    blob,
    spokenText: text,
    activeModel: 'indic-parler-local',
    voice: res.headers.get('X-TTS-Voice') || speaker,
    device: res.headers.get('X-Device') || 'cuda',
    genMs: Number(res.headers.get('X-Gen-Ms')) || 0,
    vramMb: Number(res.headers.get('X-Vram-Mb')) || 0,
    durationSec: Number(res.headers.get('X-Duration-Sec')) || 0
  };
}

export async function unloadLocalGpu(endpoint = DEFAULT_LOCAL_ENDPOINT) {
  const cleanUrl = (endpoint || DEFAULT_LOCAL_ENDPOINT).trim().replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/unload`, { method: 'POST' });
  if (!res.ok) throw new Error(`Unload failed (HTTP ${res.status})`);
  return res.json();
}

export async function synthesizeLocal({ modelId, endpoint = DEFAULT_LOCAL_ENDPOINT, ...opts }) {
  if (modelId === 'edge-tts-local') {
    return synthesizeEdgeTts({ endpoint, ...opts });
  }
  if (modelId === 'indic-parler-local') {
    return synthesizeIndicParler({ endpoint, ...opts });
  }
  const cleanUrl = (endpoint || DEFAULT_LOCAL_ENDPOINT).trim().replace(/\/+$/, '');
  throw new Error(
    `Phase 2 Local model "${modelId}" is not running yet. Start your FastAPI server at ${cleanUrl} (single-model auto load/unload) when ready.`
  );
}
