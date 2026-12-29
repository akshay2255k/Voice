export const GROQ_VOICES = [
  { id: 'diana', label: 'Diana', style: 'Female · Clear' },
  { id: 'autumn', label: 'Autumn', style: 'Female · Warm' },
  { id: 'hannah', label: 'Hannah', style: 'Female · Crisp' },
  { id: 'austin', label: 'Austin', style: 'Male · Natural' },
  { id: 'daniel', label: 'Daniel', style: 'Male · Deep' },
  { id: 'troy', label: 'Troy', style: 'Male · Bold' }
];

export async function synthesizeGroqTts({ text, voice = 'diana', model = '', signal }) {
  const res = await fetch('/api/groq-tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      voice,
      model: model || undefined,
      response_format: 'wav'
    }),
    signal
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    const err = new Error((errJson && errJson.error) || `Groq TTS HTTP ${res.status}`);
    err.status = res.status;
    err.code = (errJson && errJson.code) || 'GROQ_TTS_ERROR';
    err.details = (errJson && errJson.details) || '';
    throw err;
  }

  return {
    blob: await res.blob(),
    spokenText: text,
    activeModel: res.headers.get('X-TTS-Model') || model || 'groq-tts',
    provider: 'groq',
    voice: res.headers.get('X-TTS-Voice') || voice
  };
}
