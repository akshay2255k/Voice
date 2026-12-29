/**
 * Lazy-loaded Kokoro-82M WebGPU/WASM neural TTS engine (Zero-Install, runs in browser).
 * Downloads model weights ONLY when user explicitly selects Kokoro-82M & clicks Preview/Generate.
 */
export const KOKORO_CDN_URL = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm';

export const KOKORO_VOICES = [
  { id: 'af_heart', label: 'Heart (US Female · Best)' },
  { id: 'af_bella', label: 'Bella (US Female · Warm)' },
  { id: 'af_nicole', label: 'Nicole (US Female · Soft)' },
  { id: 'af_sky', label: 'Sky (US Female · Bright)' },
  { id: 'am_adam', label: 'Adam (US Male · Deep)' },
  { id: 'am_michael', label: 'Michael (US Male · Clear)' },
  { id: 'bf_emma', label: 'Emma (UK Female · Crisp)' },
  { id: 'bm_george', label: 'George (UK Male · Classic)' }
];

let cachedTts = null;
let loadingPromise = null;

export function getCapabilities() {
  const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;
  const hasWasm = typeof WebAssembly === 'object';
  return {
    hasWebGPU,
    hasWasm,
    device: hasWebGPU ? 'webgpu' : 'wasm',
    loaded: Boolean(cachedTts)
  };
}

function encodeFloat32ToWavBlob(floatSamples, sampleRate = 24000) {
  const numSamples = floatSamples.length;
  const dataLength = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataLength, true);

  let off = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, floatSamples[i]));
    view.setInt16(off, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
    off += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export async function ensureLoaded(onProgress) {
  if (cachedTts) return cachedTts;
  if (loadingPromise) return loadingPromise;

  const caps = getCapabilities();
  if (!caps.hasWebGPU && !caps.hasWasm) {
    throw new Error('This browser supports neither WebGPU nor WebAssembly required by Kokoro-82M.');
  }

  loadingPromise = (async () => {
    if (onProgress) onProgress({ status: 'loading-lib', progress: 5, file: 'kokoro-js' });
    const mod = await import(/* @vite-ignore */ KOKORO_CDN_URL);
    const KokoroTTS = mod && mod.KokoroTTS;
    if (!KokoroTTS) {
      throw new Error('Failed to load KokoroTTS from CDN.');
    }

    const opts = {
      dtype: 'q8',
      device: caps.hasWebGPU ? 'webgpu' : 'wasm',
      progress_callback: (info) => {
        if (onProgress && info) {
          onProgress({
            status: info.status || 'downloading',
            file: info.file || '',
            progress: typeof info.progress === 'number' ? Math.round(info.progress) : 0
          });
        }
      }
    };

    try {
      cachedTts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', opts);
    } catch (_) {
      // Fallback cleanly to WASM q8 if WebGPU initialization fails on this GPU
      if (opts.device === 'webgpu') {
        opts.device = 'wasm';
        cachedTts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', opts);
      } else {
        throw _;
      }
    }

    if (onProgress) onProgress({ status: 'ready', progress: 100, file: 'Cached in browser' });
    return cachedTts;
  })();

  try {
    return await loadingPromise;
  } finally {
    loadingPromise = null;
  }
}

export async function synthesize({ text, voice = 'af_heart', speed = 1, onProgress }) {
  const tts = await ensureLoaded(onProgress);
  const result = await tts.generate(text, {
    voice: voice || 'af_heart',
    speed: Math.min(2, Math.max(0.5, Number(speed) || 1))
  });

  if (result && typeof result.toBlob === 'function') {
    const blob = await result.toBlob();
    return { blob, spokenText: text, activeModel: 'kokoro-82m-browser' };
  }

  const samples = result && result.audio ? result.audio : result;
  const sampleRate = (result && result.sampling_rate) || 24000;
  const blob = encodeFloat32ToWavBlob(samples, sampleRate);
  return { blob, spokenText: text, activeModel: 'kokoro-82m-browser' };
}
