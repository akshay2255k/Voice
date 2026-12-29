/**
 * Configurable Hugging Face Spaces / Gradio bridge adapter slot.
 * Supports IndicF5, F5-TTS, and Chatterbox when a live Space endpoint is provided.
 */
export function normalizeEndpoint(url) {
  const trimmed = (url || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export async function synthesizeViaBridge({ modelId, endpoint, text, referenceAudioName }) {
  const cleanUrl = normalizeEndpoint(endpoint);
  if (!cleanUrl) {
    throw new Error(
      `No Hugging Face Space URL configured for ${modelId}. Paste an active Gradio Space URL in the Bridge Settings panel, or switch to Gemini TTS / Browser Native Speech.`
    );
  }

  // Attempt standard Gradio /api/predict style call
  let parsed;
  try {
    parsed = new URL(cleanUrl);
  } catch (_) {
    throw new Error('Bridge URL must be a valid https:// URL.');
  }

  const predictUrl = parsed.pathname.includes('/api/')
    ? cleanUrl
    : `${cleanUrl}/api/predict`;

  try {
    const response = await fetch(predictUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: [text, referenceAudioName || null]
      })
    });

    if (!response.ok) {
      throw new Error(
        `Bridge endpoint returned HTTP ${response.status}. Public HF Spaces can be asleep, rate-limited, or require a custom Gradio API schema.`
      );
    }

    const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
    if (contentType.startsWith('audio/')) {
      return { blob: await response.blob(), spokenText: text };
    }

    throw new Error(
      'Connected to the bridge endpoint, but its response format did not return direct audio. Verify the Space API schema or switch to Gemini TTS.'
    );
  } catch (err) {
    throw new Error(
      err && err.message
        ? err.message
        : 'Unable to reach the Hugging Face Space bridge (CORS or network error).'
    );
  }
}
