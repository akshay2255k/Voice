export const MALAYALAM_CHUNK_SIZE = 420;
export const ENGLISH_CHUNK_SIZE = 800;
const MALAYALAM_REGEX = /[\u0D00-\u0D7F]/;

const SUBSCRIPT_MAP = {
  '\u2080': '0', '\u2081': '1', '\u2082': '2', '\u2083': '3', '\u2084': '4',
  '\u2085': '5', '\u2086': '6', '\u2087': '7', '\u2088': '8', '\u2089': '9',
  '\u208A': '+', '\u208B': '-', '\u208C': '=', '\u208D': '(', '\u208E': ')'
};

const SUPERSCRIPT_MAP = {
  '\u2070': '0', '\u00B9': '1', '\u00B2': '2', '\u00B3': '3', '\u2074': '4',
  '\u2075': '5', '\u2076': '6', '\u2077': '7', '\u2078': '8', '\u2079': '9',
  '\u207A': '+', '\u207B': '-', '\u207C': '=', '\u207D': '(', '\u207E': ')'
};

/**
 * Clean Markdown, emojis, and Unicode subscripts/superscripts for reliable TTS.
 */
export function sanitizeTextForSpeech(input) {
  if (!input || typeof input !== 'string') return '';

  let text = input.replace(/\r\n/g, '\n');

  // Normalize subscripts/superscripts (e.g., H₂S -> H2S, CO₂ -> CO2, m² -> m2)
  text = text.replace(/[\u2080-\u208E]/g, (ch) => SUBSCRIPT_MAP[ch] ?? ch);
  text = text.replace(/[\u2070\u00B9\u00B2\u00B3\u2074-\u207E]/g, (ch) => SUPERSCRIPT_MAP[ch] ?? ch);

  // Friendly Malayalam chemistry phonetics when Malayalam script is present
  if (MALAYALAM_REGEX.test(text)) {
    text = text
      .replace(/NaHCO3/g, 'എൻ എ എച്ച് സി ഒ ത്രീ')
      .replace(/\bNaOH\b/g, 'എൻ എ ഒ എച്ച്')
      .replace(/\bHCl\b/g, 'എച്ച് സി എൽ')
      .replace(/\bKOH\b/g, 'കെ ഒ എച്ച്')
      .replace(/\bH2S\b/g, 'എച്ച് ടു എസ്')
      .replace(/\bCO2\b/g, 'സി ഒ ടു')
      .replace(/0\s*[–-]\s*5\s*°\s*C/gi, 'പൂജ്യം മുതൽ അഞ്ച് ഡിഗ്രി സെൽഷ്യസ്');
  }

  // Markdown links: [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1');

  // Markdown headings at start of line
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');

  // Markdown bold / italic / underline / inline code markers (keep inner text)
  text = text.replace(/```[\w-]*\n?/g, '');
  text = text.replace(/`([^`]*)`/g, '$1');
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/\*\*|__|`/g, '');
  text = text.replace(/^\s*[-*•]\s+/gm, '');

  // Remove emojis, pictographs, and variation selectors (avoids stalls / weird readouts)
  try {
    text = text.replace(/\p{Extended_Pictographic}/gu, '');
    text = text.replace(/\p{Emoji_Presentation}/gu, '');
  } catch (_) {
    // Fallback for older regex engines
    text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '');
  }
  text = text.replace(/[\uFE0E\uFE0F\u200D]/g, '');

  // Strip awkward trailing/inner underscores (e.g., (ini_enthu_) -> (ini enthu))
  text = text.replace(/_+/g, ' ');

  // Collapse excess whitespace while keeping paragraph breaks
  text = text.replace(/[ \t]{2,}/g, ' ');
  text = text.replace(/[ \t]+\n/g, '\n');
  text = text.replace(/\n[ \t]+/g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');

  return text.trim();
}

export function getRecommendedChunkSize(text) {
  return MALAYALAM_REGEX.test(text || '') ? MALAYALAM_CHUNK_SIZE : ENGLISH_CHUNK_SIZE;
}

/**
 * Split a single chunk cleanly into two smaller halves near a punctuation/space boundary.
 */
export function splitChunkInHalf(chunk) {
  const text = (chunk || '').trim();
  if (text.length < 40) return [text];
  const mid = Math.floor(text.length / 2);
  const windowStart = Math.max(20, Math.floor(text.length * 0.25));
  const windowEnd = Math.min(text.length - 20, Math.ceil(text.length * 0.75));

  // Prefer sentence boundary, then clause boundary, then whitespace nearest midpoint
  const boundaryPatterns = [/[.?!।]\s+/gu, /[;,]\s+/gu, /\s+/gu];
  for (const pattern of boundaryPatterns) {
    let bestIdx = -1;
    let bestDist = Infinity;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const idx = match.index + match[0].length;
      if (idx >= windowStart && idx <= windowEnd) {
        const dist = Math.abs(idx - mid);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      }
    }
    if (bestIdx !== -1) {
      const a = text.slice(0, bestIdx).trim();
      const b = text.slice(bestIdx).trim();
      if (a && b) return [a, b];
    }
  }
  return [text];
}

/**
 * Smart language-aware sentence chunker preserving Malayalam Unicode boundaries.
 * Malayalam: ~420 chars max. English-only: ~800 chars max.
 * Splits cleanly on \n\n, ., ?, !, ।, ;, , without cutting mid-word.
 */
export function chunkText(text, maxChunkSize) {
  const cleaned = (text || '').trim();
  if (!cleaned) return [];

  const limit = Number.isFinite(maxChunkSize) && maxChunkSize > 0
    ? maxChunkSize
    : getRecommendedChunkSize(cleaned);

  if (cleaned.length <= limit) return [cleaned];

  const paragraphs = cleaned.split(/\n{2,}/);
  const chunks = [];
  let current = '';

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed) chunks.push(trimmed);
    current = '';
  };

  const appendWords = (segment) => {
    const words = segment.split(/\s+/u);
    for (const word of words) {
      if (!word) continue;
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= limit) {
        current += ' ' + word;
      } else {
        pushCurrent();
        current = word;
      }
    }
  };

  for (const rawParagraph of paragraphs) {
    const paragraph = rawParagraph.trim();
    if (!paragraph) continue;

    if (paragraph.length <= limit) {
      if (!current) {
        current = paragraph;
      } else if (current.length + 2 + paragraph.length <= limit) {
        current += '\n\n' + paragraph;
      } else {
        pushCurrent();
        current = paragraph;
      }
      continue;
    }

    // Split long paragraph by sentence terminators
    const sentences = paragraph.split(/(?<=[.?!।])\s+/u);
    for (const rawSentence of sentences) {
      const sentence = rawSentence.trim();
      if (!sentence) continue;

      if (sentence.length <= limit) {
        if (!current) {
          current = sentence;
        } else if (current.length + 1 + sentence.length <= limit) {
          current += ' ' + sentence;
        } else {
          pushCurrent();
          current = sentence;
        }
        continue;
      }

      // Split oversized sentence on clause terminators (; ,)
      const clauses = sentence.split(/(?<=[;,])\s+/u);
      for (const rawClause of clauses) {
        const clause = rawClause.trim();
        if (!clause) continue;

        if (clause.length <= limit) {
          if (!current) {
            current = clause;
          } else if (current.length + 1 + clause.length <= limit) {
            current += ' ' + clause;
          } else {
            pushCurrent();
            current = clause;
          }
          continue;
        }

        // Last resort: split on whitespace (never mid-word)
        appendWords(clause);
      }
    }
  }

  pushCurrent();
  return chunks;
}

/**
 * Parse a WAV ArrayBuffer's RIFF chunks properly to locate fmt and data.
 */
function parseWav(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  if (view.byteLength < 12) {
    throw new Error('Invalid WAV buffer: too short.');
  }

  const readTag = (offset) =>
    String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3)
    );

  if (readTag(0) !== 'RIFF' || readTag(8) !== 'WAVE') {
    throw new Error('Invalid WAV header: expected RIFF/WAVE.');
  }

  let offset = 12;
  let fmt = null;
  let dataOffset = -1;
  let dataLength = 0;

  while (offset + 8 <= view.byteLength) {
    const chunkId = readTag(offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkDataStart = offset + 8;

    if (chunkId === 'fmt ') {
      fmt = {
        audioFormat: view.getUint16(chunkDataStart, true),
        numChannels: view.getUint16(chunkDataStart + 2, true),
        sampleRate: view.getUint32(chunkDataStart + 4, true),
        byteRate: view.getUint32(chunkDataStart + 8, true),
        blockAlign: view.getUint16(chunkDataStart + 12, true),
        bitsPerSample: view.getUint16(chunkDataStart + 14, true)
      };
    } else if (chunkId === 'data') {
      dataOffset = chunkDataStart;
      dataLength = Math.min(chunkSize, view.byteLength - chunkDataStart);
      break;
    }

    // Chunks are padded to even byte boundaries in RIFF
    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (!fmt || dataOffset < 0) {
    throw new Error('Invalid WAV file: missing fmt or data chunk.');
  }

  const pcmBytes = new Uint8Array(arrayBuffer, dataOffset, dataLength);
  return { fmt, pcmBytes };
}

const TARGET_SAMPLE_RATE = 24000;

function extractMonoInt16(fmt, pcmBytes) {
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
  const channels = Math.max(1, fmt.numChannels || 1);
  const bytesPerSample = Math.max(1, Math.round((fmt.bitsPerSample || 16) / 8));
  const frameSize = channels * bytesPerSample;
  const frameCount = Math.floor(pcmBytes.byteLength / frameSize);
  const out = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < channels; ch++) {
      const off = i * frameSize + ch * bytesPerSample;
      if (bytesPerSample === 2) {
        sum += view.getInt16(off, true) / 32768;
      } else if (bytesPerSample === 1) {
        sum += (view.getUint8(off) - 128) / 128;
      }
    }
    out[i] = sum / channels;
  }
  return out;
}

function resampleLinear(samples, fromRate, toRate) {
  if (!fromRate || fromRate === toRate || samples.length < 2) {
    return samples;
  }
  const ratio = fromRate / toRate;
  const newLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = srcIdx - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

function applyFadeInOut(samples, sampleRate, fadeMs = 10) {
  const fadeSamples = Math.min(Math.floor((sampleRate * fadeMs) / 1000), Math.floor(samples.length / 4));
  if (fadeSamples <= 1) return samples;
  for (let i = 0; i < fadeSamples; i++) {
    const gain = i / fadeSamples;
    samples[i] *= gain;
    samples[samples.length - 1 - i] *= gain;
  }
  return samples;
}

function floatToInt16Bytes(samples) {
  const out = new ArrayBuffer(samples.length * 2);
  const view = new DataView(out);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
  }
  return new Uint8Array(out);
}

function normalizeRms(samples, targetRms = 0.16, maxGain = 3.0) {
  if (!samples || samples.length === 0) return samples;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
  }
  const rms = Math.sqrt(sumSq / samples.length);
  if (rms < 0.004) return samples;
  const gain = Math.min(maxGain, Math.max(0.4, targetRms / rms));
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] * gain;
    samples[i] = v > 0.98 ? 0.98 : v < -0.98 ? -0.98 : v;
  }
  return samples;
}

function encodeMonoWav24k(sampleChunks, pauseAfterMsList = []) {
  const byteChunks = [];
  let totalDataLength = 0;

  for (let i = 0; i < sampleChunks.length; i++) {
    const samples = sampleChunks[i];
    applyFadeInOut(samples, TARGET_SAMPLE_RATE, 10);
    normalizeRms(samples, 0.16, 2.8);
    const pcmChunk = floatToInt16Bytes(samples);
    byteChunks.push(pcmChunk);
    totalDataLength += pcmChunk.byteLength;

    if (i < sampleChunks.length - 1) {
      const pauseMs = Number(pauseAfterMsList[i]);
      if (Number.isFinite(pauseMs) && pauseMs > 0) {
        const bytesPerMs = (TARGET_SAMPLE_RATE * 2) / 1000;
        let silenceBytes = Math.round(bytesPerMs * Math.min(pauseMs, 2500));
        silenceBytes -= silenceBytes % 2;
        if (silenceBytes > 0) {
          byteChunks.push(new Uint8Array(silenceBytes));
          totalDataLength += silenceBytes;
        }
      }
    }
  }

  const out = new ArrayBuffer(44 + totalDataLength);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalDataLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, TARGET_SAMPLE_RATE, true);
  view.setUint32(28, TARGET_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, totalDataLength, true);

  let writeOffset = 44;
  for (const pcm of byteChunks) {
    bytes.set(pcm, writeOffset);
    writeOffset += pcm.byteLength;
  }

  return new Blob([out], { type: 'audio/wav' });
}

/**
 * Decode and stitch BOTH WAV and MP3 audio blobs into one seamless 24kHz mono 16-bit WAV.
 * Applies ~10ms fade-in/out, gentle RMS loudness leveling, and natural silence gaps.
 */
export async function stitchAudioBlobs(blobs, pauseAfterMsList = []) {
  if (!blobs || blobs.length === 0) {
    throw new Error('No audio chunks to stitch.');
  }

  // Fast path if all blobs are WAV and we have no Web Audio context
  const AudioCtx = typeof window !== 'undefined'
    ? (window.AudioContext || window.webkitAudioContext)
    : null;

  const sampleChunks = [];
  let audioCtx = null;

  try {
    for (const blob of blobs) {
      const buffer = await blob.arrayBuffer();
      const view = new Uint8Array(buffer);
      const isWav =
        view.length >= 12 &&
        view[0] === 82 && view[1] === 73 && view[2] === 70 && view[3] === 70 &&
        view[8] === 87 && view[9] === 65 && view[10] === 86 && view[11] === 69;

      if (isWav) {
        const info = parseWav(buffer);
        const mono = extractMonoInt16(info.fmt, info.pcmBytes);
        sampleChunks.push(resampleLinear(mono, info.fmt.sampleRate, TARGET_SAMPLE_RATE));
      } else if (AudioCtx) {
        if (!audioCtx) audioCtx = new AudioCtx();
        const decoded = await audioCtx.decodeAudioData(buffer.slice(0));
        const chCount = decoded.numberOfChannels;
        const len = decoded.length;
        const mono = new Float32Array(len);
        for (let ch = 0; ch < chCount; ch++) {
          const chData = decoded.getChannelData(ch);
          for (let i = 0; i < len; i++) {
            mono[i] += chData[i] / chCount;
          }
        }
        sampleChunks.push(resampleLinear(mono, decoded.sampleRate, TARGET_SAMPLE_RATE));
      } else {
        throw new Error('Non-WAV audio decoding requires a browser AudioContext.');
      }
    }
  } finally {
    if (audioCtx && typeof audioCtx.close === 'function') {
      audioCtx.close().catch(() => {});
    }
  }

  return encodeMonoWav24k(sampleChunks, pauseAfterMsList);
}

/**
 * Stitch multiple WAV Blobs into one valid 24kHz mono 16-bit RIFF/WAVE Blob.
 * Safely resamples differing sample rates, applies ~10ms fade-in/out to prevent clicks,
 * and inserts optional smooth silence gaps (pauseAfterMsList[i] ms after blob i).
 */
export async function stitchWavBlobs(blobs, pauseAfterMsList = []) {
  return stitchAudioBlobs(blobs, pauseAfterMsList);
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

/**
 * Minimal animated HTML5 Canvas waveform visualizer.
 * Uses Web Audio AnalyserNode for real audio blobs, or a clean pulse for Web Speech API.
 */
export class WaveformVisualizer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.audioCtx = null;
    this.analyser = null;
    this.source = null;
    this.dataArray = null;
    this.rafId = null;
    this.mode = 'idle'; // 'idle' | 'audio' | 'pulse'
    this.phase = 0;

    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.drawIdle();
  }

  resize() {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(rect.width, 160);
    const height = Math.max(rect.height, 44);
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = width;
    this.height = height;
    if (this.mode === 'idle') {
      this.drawIdle();
    }
  }

  connectAudioElement(audioEl) {
    if (!audioEl || this.source) return;
    try {
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextCtor) return;
      this.audioCtx = new AudioContextCtor();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 128;
      this.source = this.audioCtx.createMediaElementSource(audioEl);
      this.source.connect(this.analyser);
      this.analyser.connect(this.audioCtx.destination);
      this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    } catch (_) {
      this.analyser = null;
    }
  }

  startAudio() {
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    this.mode = this.analyser ? 'audio' : 'pulse';
    this.loop();
  }

  startPulse() {
    this.mode = 'pulse';
    this.loop();
  }

  stop() {
    this.mode = 'idle';
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.drawIdle();
  }

  loop() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    const render = () => {
      if (this.mode === 'idle') return;
      this.phase += 0.08;
      if (this.mode === 'audio' && this.analyser && this.dataArray) {
        this.analyser.getByteFrequencyData(this.dataArray);
        this.drawBars(this.dataArray);
      } else {
        this.drawPulse();
      }
      this.rafId = requestAnimationFrame(render);
    };
    this.rafId = requestAnimationFrame(render);
  }

  drawIdle() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    const barCount = Math.max(24, Math.floor(w / 6));
    const gap = 3;
    const barW = Math.max(2, (w - gap * (barCount - 1)) / barCount);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';

    for (let i = 0; i < barCount; i++) {
      const env = Math.sin((i / (barCount - 1)) * Math.PI);
      const barH = Math.max(3, Math.round(3 + env * 7));
      const x = i * (barW + gap);
      const y = (h - barH) / 2;
      ctx.fillRect(x, y, barW, barH);
    }
  }

  drawBars(data) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    const barCount = Math.max(24, Math.floor(w / 6));
    const gap = 3;
    const barW = Math.max(2, (w - gap * (barCount - 1)) / barCount);

    for (let i = 0; i < barCount; i++) {
      const idx = Math.floor((i / barCount) * data.length);
      const value = data[idx] / 255;
      const barH = Math.max(4, value * (h - 8));
      const x = i * (barW + gap);
      const y = (h - barH) / 2;
      ctx.fillStyle = `rgba(255, 255, 255, ${0.28 + value * 0.72})`;
      ctx.fillRect(x, y, barW, barH);
    }
  }

  drawPulse() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    const barCount = Math.max(24, Math.floor(w / 6));
    const gap = 3;
    const barW = Math.max(2, (w - gap * (barCount - 1)) / barCount);

    for (let i = 0; i < barCount; i++) {
      const norm = i / (barCount - 1);
      const env = Math.sin(norm * Math.PI);
      const wave = 0.45 + 0.55 * Math.sin(this.phase + i * 0.42);
      const barH = Math.max(4, env * wave * (h - 10));
      const x = i * (barW + gap);
      const y = (h - barH) / 2;
      ctx.fillStyle = `rgba(255, 255, 255, ${0.32 + env * wave * 0.62})`;
      ctx.fillRect(x, y, barW, barH);
    }
  }
}
