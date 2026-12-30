export const GEMINI_VOICES = [
  { id: 'Kore', label: 'Kore', style: 'Firm & Clear' },
  { id: 'Puck', label: 'Puck', style: 'Upbeat & Friendly' },
  { id: 'Aoede', label: 'Aoede', style: 'Warm & Breezy' },
  { id: 'Charon', label: 'Charon', style: 'Deep & Informative' },
  { id: 'Fenrir', label: 'Fenrir', style: 'Bold & Excitable' },
  { id: 'Leda', label: 'Leda', style: 'Soft & Youthful' },
  { id: 'Orus', label: 'Orus', style: 'Calm & Grounded' },
  { id: 'Zephyr', label: 'Zephyr', style: 'Bright & Airy' }
];

export const STYLE_PRESETS = [
  { value: 'energetic storyteller', label: 'Energetic Storyteller' },
  { value: 'warm friendly Malayalam teacher', label: 'Friendly Teacher' },
  { value: 'fast hype Instagram reel host', label: 'Hype Reel' },
  { value: 'warm and conversational', label: 'Conversational' },
  { value: 'calm documentary narrator', label: 'Documentary' },
  { value: 'authoritative news anchor', label: 'News Anchor' },
  { value: 'dramatic and suspenseful', label: 'Dramatic / Thriller' },
  { value: 'serious cautionary warning', label: 'Serious Warning' },
  { value: 'cheerful and excited', label: 'Happy / Excited' },
  { value: 'soft emotional and heartfelt', label: 'Emotional / Sad' },
  { value: 'bold motivational speaker', label: 'Motivational' },
  { value: 'deep cinematic movie trailer', label: 'Cinematic Trailer' },
  { value: 'engaging podcast host', label: 'Podcast Host' },
  { value: 'crisp tutorial host', label: 'Tutorial Host' },
  { value: 'witty playful and charismatic', label: 'Witty / Playful' }
];

export const SAMPLE_PROMPTS = {
  malayalam:
    'നമസ്കാരം! വോക്സ്ഫ്ലോ സ്റ്റുഡിയോയിലേക്ക് സ്വാഗതം. മികച്ച ശബ്ദനിലവാരത്തോടെ മലയാളവും ഇംഗ്ലീഷും നിങ്ങൾക്ക് വളരെ എളുപ്പത്തിൽ സൃഷ്ടിക്കാം.',
  manglish:
    'Namaskaram! VoxFlow Studio-yilekku swaagatham. Nalla clear aaya Malayalam voice-il ningalude scripts ippo generate cheyyam.',
  english:
    'Welcome to VoxFlow Studio. Craft expressive, studio-grade narration in seconds with seamless long-text chunking and real-time waveform monitoring.'
};

export const MODELS = [
  {
    id: 'elevenlabs-tts',
    name: 'ElevenLabs',
    subtitle: 'Studio Neural TTS',
    engine: 'Cloud Proxy (/api/elevenlabs)',
    engineType: 'elevenlabs-proxy',
    languages: ['ml', 'en'],
    languagesLabel: 'EN & മലയാളം',
    badge: 'ElevenLabs Ready',
    badgeKind: 'ready',
    status: 'checking',
    phase: 1,
    qualityRank: 102,
    malayalamRank: 98,
    speedRank: 88,
    cloningRank: 10,
    supportsCloning: false,
    supportsStyle: false,
    zeroInstall: true,
    readyNow: true,
    description:
      'Industry-leading ElevenLabs studio voices with live credit tracking, 0.5x Turbo/Flash models, and automatic multi-key failover.'
  },
  {
    id: 'gemini-tts',
    name: 'Gemini TTS',
    subtitle: 'Background AI',
    engine: 'Cloud Proxy (/api/tts)',
    engineType: 'gemini-proxy',
    languages: ['ml', 'en'],
    languagesLabel: 'EN & മലയാളം',
    badge: 'API Ready',
    badgeKind: 'ready',
    status: 'checking',
    phase: 1,
    qualityRank: 100,
    malayalamRank: 100,
    speedRank: 75,
    cloningRank: 10,
    supportsCloning: false,
    supportsStyle: true,
    zeroInstall: true,
    readyNow: true,
    description:
      'High-fidelity cloud neural TTS with automatic Manglish → Malayalam transliteration. Users never enter an API key.'
  },
  {
    id: 'groq-tts',
    name: 'Groq TTS (Orpheus)',
    subtitle: 'Ultra-Fast Cloud',
    engine: 'Cloud Proxy (/api/groq-tts)',
    engineType: 'groq-proxy',
    languages: ['en'],
    languagesLabel: 'English',
    badge: 'Groq Ready',
    badgeKind: 'bridge',
    status: 'checking',
    phase: 1,
    qualityRank: 94,
    malayalamRank: 8,
    speedRank: 96,
    cloningRank: 10,
    supportsCloning: false,
    supportsStyle: false,
    zeroInstall: true,
    readyNow: true,
    description:
      'Ultra-low-latency Groq Orpheus English speech via /api/groq-tts. Zero key input by users.'
  },
  {
    id: 'kokoro-browser',
    name: 'Kokoro-82M',
    subtitle: 'Browser Direct',
    engine: 'WebGPU / WASM',
    engineType: 'kokoro-browser',
    languages: ['en'],
    languagesLabel: 'English',
    badge: 'Browser Direct',
    badgeKind: 'bridge',
    status: 'lazy',
    phase: 1,
    qualityRank: 92,
    malayalamRank: 10,
    speedRank: 60,
    cloningRank: 10,
    supportsCloning: false,
    supportsStyle: false,
    zeroInstall: true,
    readyNow: true,
    description:
      'Top open-source English voice model lazy-loaded in your browser only when explicitly selected. No heavy startup download.'
  },
  {
    id: 'indicf5-bridge',
    name: 'IndicF5',
    subtitle: 'Online Bridge',
    engine: 'Hugging Face Space',
    engineType: 'online-bridge',
    languages: ['ml', 'en'],
    languagesLabel: 'Malayalam & Indic',
    badge: 'Online Bridge',
    badgeKind: 'bridge',
    status: 'bridge',
    phase: 1,
    qualityRank: 88,
    malayalamRank: 94,
    speedRank: 45,
    cloningRank: 95,
    supportsCloning: true,
    supportsStyle: false,
    zeroInstall: true,
    readyNow: false,
    defaultEndpoint: '',
    description:
      'Connect your active Hugging Face Space / Gradio endpoint for expressive Malayalam & Indic voice cloning. Public queues may vary.'
  },
  {
    id: 'f5-bridge',
    name: 'F5-TTS',
    subtitle: 'Online Bridge',
    engine: 'Hugging Face Space',
    engineType: 'online-bridge',
    languages: ['en'],
    languagesLabel: 'English',
    badge: 'Online Bridge',
    badgeKind: 'bridge',
    status: 'bridge',
    phase: 1,
    qualityRank: 86,
    malayalamRank: 15,
    speedRank: 42,
    cloningRank: 92,
    supportsCloning: true,
    supportsStyle: false,
    zeroInstall: true,
    readyNow: false,
    defaultEndpoint: '',
    description:
      'Zero-shot English voice cloning via a configurable Hugging Face Space / Gradio bridge URL.'
  },
  {
    id: 'chatterbox-bridge',
    name: 'Chatterbox',
    subtitle: 'Online Bridge',
    engine: 'Hugging Face Space',
    engineType: 'online-bridge',
    languages: ['en'],
    languagesLabel: 'English (Expressive)',
    badge: 'Online Bridge',
    badgeKind: 'bridge',
    status: 'bridge',
    phase: 1,
    qualityRank: 85,
    malayalamRank: 12,
    speedRank: 48,
    cloningRank: 90,
    supportsCloning: true,
    supportsStyle: true,
    zeroInstall: true,
    readyNow: false,
    defaultEndpoint: '',
    description:
      'Emotion-rich English synthesis with optional voice cloning over a configurable Gradio bridge.'
  },
  {
    id: 'browser-native',
    name: 'Browser Native Speech',
    subtitle: 'Web Speech API',
    engine: 'Web Speech API',
    engineType: 'browser-native',
    languages: ['en', 'ml'],
    languagesLabel: 'EN & മലയാളം (device)',
    badge: 'Instant · Zero API',
    badgeKind: 'ready',
    status: 'ready',
    phase: 1,
    qualityRank: 40,
    malayalamRank: 45,
    speedRank: 100,
    cloningRank: 0,
    supportsCloning: false,
    supportsStyle: false,
    zeroInstall: true,
    readyNow: true,
    description:
      'Always-available fallback powered by your browser and OS voices. Zero API keys, zero network latency.'
  },
  // Phase 2 — Laptop Direct slots (http://localhost:8000 FastAPI)
  {
    id: 'kokoro-local',
    name: 'Kokoro-82M Local',
    subtitle: 'Laptop Direct',
    engine: 'FastAPI localhost:8000',
    engineType: 'laptop-direct',
    languages: ['en'],
    languagesLabel: 'English',
    badge: 'Phase 2 · Local',
    badgeKind: 'phase2',
    status: 'phase2',
    phase: 2,
    qualityRank: 90,
    malayalamRank: 8,
    speedRank: 92,
    cloningRank: 0,
    supportsCloning: false,
    supportsStyle: false,
    zeroInstall: false,
    readyNow: false,
    description: 'Planned Phase 2 local FastAPI slot with single-model auto load/unload.'
  },
  {
    id: 'chatterbox-local',
    name: 'Chatterbox Local',
    subtitle: 'Laptop Direct',
    engine: 'FastAPI localhost:8000',
    engineType: 'laptop-direct',
    languages: ['en'],
    languagesLabel: 'English (Expressive)',
    badge: 'Phase 2 · Local',
    badgeKind: 'phase2',
    status: 'phase2',
    phase: 2,
    qualityRank: 89,
    malayalamRank: 8,
    speedRank: 80,
    cloningRank: 94,
    supportsCloning: true,
    supportsStyle: true,
    zeroInstall: false,
    readyNow: false,
    description: 'Planned Phase 2 local slot for expressive emotion and voice cloning.'
  },
  {
    id: 'f5-local',
    name: 'F5-TTS Local',
    subtitle: 'Laptop Direct',
    engine: 'FastAPI localhost:8000',
    engineType: 'laptop-direct',
    languages: ['en'],
    languagesLabel: 'English',
    badge: 'Phase 2 · Local',
    badgeKind: 'phase2',
    status: 'phase2',
    phase: 2,
    qualityRank: 87,
    malayalamRank: 8,
    speedRank: 78,
    cloningRank: 93,
    supportsCloning: true,
    supportsStyle: false,
    zeroInstall: false,
    readyNow: false,
    description: 'Planned Phase 2 local slot for high-speed English voice cloning.'
  },
  {
    id: 'xtts-local',
    name: 'Coqui XTTS-v2 Local',
    subtitle: 'Laptop Direct',
    engine: 'FastAPI localhost:8000',
    engineType: 'laptop-direct',
    languages: ['en'],
    languagesLabel: 'Multilingual',
    badge: 'Phase 2 · Local',
    badgeKind: 'phase2',
    status: 'phase2',
    phase: 2,
    qualityRank: 82,
    malayalamRank: 30,
    speedRank: 65,
    cloningRank: 91,
    supportsCloning: true,
    supportsStyle: false,
    zeroInstall: false,
    readyNow: false,
    description: 'Planned Phase 2 local slot for multilingual cloning.'
  },
  {
    id: 'indicf5-local',
    name: 'IndicF5 Local',
    subtitle: 'Laptop Direct',
    engine: 'FastAPI localhost:8000',
    engineType: 'laptop-direct',
    languages: ['ml', 'en'],
    languagesLabel: 'Malayalam & Indic',
    badge: 'Phase 2 · Local',
    badgeKind: 'phase2',
    status: 'phase2',
    phase: 2,
    qualityRank: 93,
    malayalamRank: 96,
    speedRank: 72,
    cloningRank: 96,
    supportsCloning: true,
    supportsStyle: false,
    zeroInstall: false,
    readyNow: false,
    description: 'Planned Phase 2 local slot for offline Malayalam & Indic cloning.'
  },
  {
    id: 'indic-parler-local',
    name: 'Indic Parler-TTS Local',
    subtitle: 'Local GPU · Offline',
    engine: 'FastAPI localhost:8010',
    engineType: 'laptop-direct',
    languages: ['ml', 'en'],
    languagesLabel: 'മലയാളം & Indic (Offline GPU)',
    badge: 'Local GPU',
    badgeKind: 'phase2',
    status: 'phase2',
    phase: 2,
    qualityRank: 88,
    malayalamRank: 92,
    speedRank: 74,
    cloningRank: 10,
    supportsCloning: false,
    supportsStyle: true,
    zeroInstall: false,
    readyNow: false,
    description: '100% offline AI4Bharat Indic Parler-TTS on CUDA GPU with natural Malayalam speakers & voice style descriptions.'
  },
  {
    id: 'edge-tts-local',
    name: 'edge-tts Local',
    subtitle: 'Laptop Direct',
    engine: 'FastAPI localhost:8010',
    engineType: 'laptop-direct',
    languages: ['ml', 'en'],
    languagesLabel: 'EN & മലയാളം',
    badge: 'Phase 2 · Local',
    badgeKind: 'phase2',
    status: 'phase2',
    phase: 2,
    qualityRank: 78,
    malayalamRank: 82,
    speedRank: 95,
    cloningRank: 0,
    supportsCloning: false,
    supportsStyle: false,
    zeroInstall: false,
    readyNow: false,
    description: 'Fast Microsoft Neural voices (Malayalam & English) via local FastAPI backend. 0 VRAM.'
  },
  {
    id: 'piper-local',
    name: 'Piper TTS Offline',
    subtitle: 'Laptop Direct',
    engine: 'FastAPI localhost:8000',
    engineType: 'laptop-direct',
    languages: ['en'],
    languagesLabel: 'English (Offline CPU)',
    badge: 'Phase 2 · Local',
    badgeKind: 'phase2',
    status: 'phase2',
    phase: 2,
    qualityRank: 60,
    malayalamRank: 20,
    speedRank: 98,
    cloningRank: 0,
    supportsCloning: false,
    supportsStyle: false,
    zeroInstall: false,
    readyNow: false,
    description: 'Planned Phase 2 ultra-fast CPU offline fallback.'
  }
];

export function filterAndSortModels(
  models,
  { filter = 'all', sort = 'quality', apiOnline = true, edgeLocalOnline = false, parlerLocalOnline = false } = {}
) {
  const filtered = models.filter((model) => {
    const isEdgeLive = model.id === 'edge-tts-local' && edgeLocalOnline;
    const isParlerLive = model.id === 'indic-parler-local' && parlerLocalOnline;
    const isLocalLive = isEdgeLive || isParlerLive;
    switch (filter) {
      case 'ready':
        return isLocalLive || (model.readyNow && (model.id !== 'gemini-tts' || apiOnline));
      case 'malayalam':
        return model.languages.includes('ml');
      case 'zero-install':
        return model.zeroInstall || isLocalLive;
      case 'cloning':
        return model.supportsCloning;
      case 'phase2':
        return model.phase === 2;
      default:
        return true;
    }
  });

  const sorted = [...filtered].sort((a, b) => {
    const aLocalLive = (a.id === 'edge-tts-local' && edgeLocalOnline) || (a.id === 'indic-parler-local' && parlerLocalOnline);
    const bLocalLive = (b.id === 'edge-tts-local' && edgeLocalOnline) || (b.id === 'indic-parler-local' && parlerLocalOnline);

    // Auto-demote offline Gemini when health check explicitly reports offline
    const aOfflinePenalty = a.id === 'gemini-tts' && !apiOnline ? -1000 : 0;
    const bOfflinePenalty = b.id === 'gemini-tts' && !apiOnline ? -1000 : 0;

    // Promote live local models alongside Phase 1 models
    const aPhaseBoost = a.phase === 1 || aLocalLive ? 50 : 0;
    const bPhaseBoost = b.phase === 1 || bLocalLive ? 50 : 0;

    if (sort === 'malayalam') {
      return (
        b.malayalamRank + bPhaseBoost + bOfflinePenalty -
        (a.malayalamRank + aPhaseBoost + aOfflinePenalty)
      );
    }
    if (sort === 'speed') {
      return (
        b.speedRank + bPhaseBoost + bOfflinePenalty -
        (a.speedRank + aPhaseBoost + aOfflinePenalty)
      );
    }
    if (sort === 'cloning') {
      const aClone = a.supportsCloning ? bRankSafe(a.cloningRank) + 200 : a.cloningRank;
      const bClone = b.supportsCloning ? bRankSafe(b.cloningRank) + 200 : b.cloningRank;
      return bClone - aClone;
    }
    // Default: best quality first
    return (
      b.qualityRank + bPhaseBoost + bOfflinePenalty -
      (a.qualityRank + aPhaseBoost + aOfflinePenalty)
    );
  });

  return sorted;
}

function bRankSafe(n) {
  return Number.isFinite(n) ? n : 0;
}
