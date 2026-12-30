import {
  MODELS,
  GEMINI_VOICES,
  STYLE_PRESETS,
  SAMPLE_PROMPTS,
  filterAndSortModels
} from './models.js';
import {
  chunkText,
  sanitizeTextForSpeech,
  splitChunkInHalf,
  getRecommendedChunkSize,
  stitchAudioBlobs,
  stitchWavBlobs,
  formatTime,
  WaveformVisualizer
} from './audio.js';
import { saveJob, loadJob, clearJob } from './queue.js';
import * as geminiProxy from './engines/geminiProxy.js';
import * as elevenlabsProxy from './engines/elevenlabsProxy.js';
import * as groqProxy from './engines/groqProxy.js';
import * as hfBridge from './engines/hfBridge.js';
import * as browserSpeech from './engines/browserSpeech.js';
import * as browserKokoro from './engines/browserKokoro.js';
import * as onlineBridge from './engines/onlineBridge.js';
import * as laptopDirect from './engines/laptopDirect.js';

const HISTORY_KEY = 'voxflow_studio_history_v1';
const BRIDGE_URLS_KEY = 'voxflow_studio_bridge_urls_v1';
const EXTRA_KEYS_KEY = 'voxflow_studio_extra_keys_v1';
const EXTRA_KEYS_MAP_KEY = 'voxflow_studio_extra_keys_by_provider_v1';
const AUTO_FAILOVER_KEY = 'voxflow_studio_auto_failover_v1';
const EDGE_FALLBACK_KEY = 'voxflow_studio_edge_fallback_v1';
const PREFS_KEY = 'voxflow_studio_prefs_v1';

const savedPrefs = loadJson(PREFS_KEY, {});
const legacyGeminiKeys = loadJson(EXTRA_KEYS_KEY, []);
const loadedKeysMap = loadJson(EXTRA_KEYS_MAP_KEY, null) || {
  gemini: Array.isArray(legacyGeminiKeys) ? legacyGeminiKeys : [],
  elevenlabs: [],
  groq: [],
  hf: []
};

function savePrefs() {
  saveJson(PREFS_KEY, {
    voice: state.voice,
    selectedGeminiModel: state.selectedGeminiModel,
    directorBrain: state.directorBrain,
    language: state.language,
    autoTransliterate: state.autoTransliterate,
    sanitizeForSpeech: state.sanitizeForSpeech,
    fallbackToEdgeOn429: state.fallbackToEdgeOn429,
    style: state.style,
    elModelId: state.elModelId,
    elVoiceId: state.elVoiceId,
    elCustomVoiceId: state.elCustomVoiceId,
    elStability: state.elStability,
    elSimilarity: state.elSimilarity,
    elStyle: state.elStyle,
    elSpeed: state.elSpeed,
    elSpeakerBoost: state.elSpeakerBoost,
    elOutputFormat: state.elOutputFormat,
    elLanguageCode: state.elLanguageCode,
    elNorm: state.elNorm,
    parlerSpeaker: state.parlerSpeaker,
    parlerDescription: state.parlerDescription
  });
}

const state = {
  selectedModelId: 'gemini-tts',
  filter: 'all',
  sort: 'quality',
  language: savedPrefs.language === 'en' ? 'en' : 'ml',
  autoTransliterate: savedPrefs.autoTransliterate !== false,
  sanitizeForSpeech: savedPrefs.sanitizeForSpeech !== false,
  autoFailover: loadJson(AUTO_FAILOVER_KEY, true),
  fallbackToEdgeOn429:
    typeof savedPrefs.fallbackToEdgeOn429 === 'boolean'
      ? savedPrefs.fallbackToEdgeOn429
      : false,
  extraKeys: loadedKeysMap.gemini || [],
  extraKeysByProvider: {
    gemini: loadedKeysMap.gemini || [],
    elevenlabs: loadedKeysMap.elevenlabs || [],
    groq: loadedKeysMap.groq || [],
    hf: loadedKeysMap.hf || []
  },
  keyPoolActiveProvider: 'gemini',
  elInfo: {
    configured: false,
    ok: false,
    totalCharacterLimit: 0,
    totalCharacterCount: 0,
    totalRemainingCredits: 0,
    keyPool: [],
    models: [],
    voices: []
  },
  elModelId: typeof savedPrefs.elModelId === 'string' && savedPrefs.elModelId ? savedPrefs.elModelId : 'eleven_v4_turbo',
  elVoiceId: typeof savedPrefs.elVoiceId === 'string' ? savedPrefs.elVoiceId : '',
  elCustomVoiceId: typeof savedPrefs.elCustomVoiceId === 'string' ? savedPrefs.elCustomVoiceId : '',
  elVoiceSearch: '',
  elStability: Number.isFinite(Number(savedPrefs.elStability)) ? Number(savedPrefs.elStability) : 0.5,
  elSimilarity: Number.isFinite(Number(savedPrefs.elSimilarity)) ? Number(savedPrefs.elSimilarity) : 0.75,
  elStyle: Number.isFinite(Number(savedPrefs.elStyle)) ? Number(savedPrefs.elStyle) : 0,
  elSpeed: Number.isFinite(Number(savedPrefs.elSpeed)) ? Number(savedPrefs.elSpeed) : 1,
  elSpeakerBoost: savedPrefs.elSpeakerBoost !== false,
  elOutputFormat: typeof savedPrefs.elOutputFormat === 'string' ? savedPrefs.elOutputFormat : 'mp3_44100_128',
  elLanguageCode: typeof savedPrefs.elLanguageCode === 'string' ? savedPrefs.elLanguageCode : 'auto',
  elNorm: typeof savedPrefs.elNorm === 'string' ? savedPrefs.elNorm : 'auto',
  elSeed: '',
  lastUntaggedText: null,
  sessionChars: 0,
  sessionCalls: 0,
  selectedGeminiModel: typeof savedPrefs.selectedGeminiModel === 'string' ? savedPrefs.selectedGeminiModel : '',
  voice: typeof savedPrefs.voice === 'string' && savedPrefs.voice ? savedPrefs.voice : 'Kore',
  groqVoice: 'diana',
  kokoroVoice: 'af_heart',
  directorBrain: savedPrefs.directorBrain || 'auto',
  browserVoiceURI: '',
  edgeLocalOnline: false,
  edgeVoices: [],
  edgeVoiceId: '',
  parlerLocalOnline: false,
  parlerLoaded: false,
  parlerGpuName: '',
  parlerVramTotalMb: 0,
  parlerVramAllocMb: 0,
  parlerSpeakers: [
    { id: 'Anjali', name: 'Anjali (Malayalam Female · Clear & Natural)', language: 'ml', gender: 'Female' },
    { id: 'Harish', name: 'Harish (Malayalam Male · Warm & Deep)', language: 'ml', gender: 'Male' },
    { id: 'Anju', name: 'Anju (Malayalam Female · Soft & Expressive)', language: 'ml', gender: 'Female' },
    { id: 'Jaya', name: 'Jaya (Indic Female · Crisp Narration)', language: 'ml', gender: 'Female' },
    { id: 'Rohit', name: 'Rohit (Indic Male · Conversational)', language: 'en', gender: 'Male' },
    { id: 'Divya', name: 'Divya (Indic Female · Studio Clear)', language: 'en', gender: 'Female' }
  ],
  parlerSpeaker: typeof savedPrefs.parlerSpeaker === 'string' && savedPrefs.parlerSpeaker ? savedPrefs.parlerSpeaker : 'Anjali',
  parlerDescription: typeof savedPrefs.parlerDescription === 'string' ? savedPrefs.parlerDescription : '',
  refAudioBase64: '',
  refAudioMime: '',
  providers: {
    gemini: { configured: false, keyCount: 0, ready: false, keyPool: [] },
    elevenlabs: { configured: false, keyCount: 0, ready: false, totalRemainingCredits: 0, keyPool: [] },
    groq: { configured: false, ready: false, availableTtsModels: [], keyPool: [] },
    hf: { configured: false, ready: false, username: null, keyPool: [] }
  },
  pendingRecoveryJob: null,
  waitActionResolver: null,
  style: typeof savedPrefs.style === 'string' ? savedPrefs.style : '',
  speed: 1,
  pitch: 1,
  isGenerating: false,
  isAnalyzing: false,
  abortController: null,
  directedChunks: [],
  previewCache: new Map(), // `${model}|${voice}|${lang}` -> blob
  apiHealth: {
    ok: false,
    configured: false,
    keyFormat: 'none',
    statusCode: null,
    activeTtsModel: 'gemini-2.5-flash-preview-tts',
    availableTtsModels: [],
    keyPool: [],
    message: 'Checking /api/health…'
  },
  currentAudioUrl: null,
  currentAudioBlob: null,
  isSpeakingNative: false,
  history: loadJson(HISTORY_KEY, []),
  sessionBlobs: new Map(), // historyId -> objectUrl
  bridgeUrls: loadJson(BRIDGE_URLS_KEY, {}),
  referenceAudioName: ''
};

// DOM references
const el = {
  appShell: document.getElementById('appShell'),
  healthPill: document.getElementById('healthPill'),
  healthDot: document.getElementById('healthDot'),
  healthText: document.getElementById('healthText'),
  openKeyPoolBtn: document.getElementById('openKeyPoolBtn'),
  keyPoolCount: document.getElementById('keyPoolCount'),
  keyPoolModal: document.getElementById('keyPoolModal'),
  closeKeyPoolBtn: document.getElementById('closeKeyPoolBtn'),
  testAllKeysBtn: document.getElementById('testAllKeysBtn'),
  resetCooldownsBtn: document.getElementById('resetCooldownsBtn'),
  autoFailoverToggle: document.getElementById('autoFailoverToggle'),
  keyPoolList: document.getElementById('keyPoolList'),
  keyPoolProviderTabs: document.getElementById('keyPoolProviderTabs'),
  addKeyProviderLabel: document.getElementById('addKeyProviderLabel'),
  providerOverviewStrip: document.getElementById('providerOverviewStrip'),
  extraKeyInput: document.getElementById('extraKeyInput'),
  estimatorBar: document.getElementById('estimatorBar'),
  estOverall: document.getElementById('estOverall'),
  estUsed: document.getElementById('estUsed'),
  estRemaining: document.getElementById('estRemaining'),
  estCost: document.getElementById('estCost'),
  estProgressFill: document.getElementById('estProgressFill'),
  estAddKeyBtn: document.getElementById('estAddKeyBtn'),
  estSwitchHalfBtn: document.getElementById('estSwitchHalfBtn'),
  autoTagBtn: document.getElementById('autoTagBtn'),
  undoTagsBtn: document.getElementById('undoTagsBtn'),
  clearTagsBtn: document.getElementById('clearTagsBtn'),
  audioTagsBar: document.getElementById('audioTagsBar'),
  audioTagModelNote: document.getElementById('audioTagModelNote'),
  elevenlabsSection: document.getElementById('elevenlabsSection'),
  elModelSelect: document.getElementById('elModelSelect'),
  elVoiceSearch: document.getElementById('elVoiceSearch'),
  elVoiceSlotMount: document.getElementById('elVoiceSlotMount'),
  voiceSection: document.getElementById('voiceSection'),
  voiceBlock: document.getElementById('voiceBlock'),
  genericSpeedSection: document.getElementById('genericSpeedSection'),
  elCustomVoiceId: document.getElementById('elCustomVoiceId'),
  elResetDefaultsBtn: document.getElementById('elResetDefaultsBtn'),
  elStabilitySlider: document.getElementById('elStabilitySlider'),
  elStabilityValue: document.getElementById('elStabilityValue'),
  elSimilaritySlider: document.getElementById('elSimilaritySlider'),
  elSimilarityValue: document.getElementById('elSimilarityValue'),
  elStyleSlider: document.getElementById('elStyleSlider'),
  elStyleValue: document.getElementById('elStyleValue'),
  elSpeedSlider: document.getElementById('elSpeedSlider'),
  elSpeedValue: document.getElementById('elSpeedValue'),
  elSpeakerBoostToggle: document.getElementById('elSpeakerBoostToggle'),
  elFormatSelect: document.getElementById('elFormatSelect'),
  elLanguageSelect: document.getElementById('elLanguageSelect'),
  elNormSelect: document.getElementById('elNormSelect'),
  elSeedInput: document.getElementById('elSeedInput'),
  elCreditsHint: document.getElementById('elCreditsHint'),
  addExtraKeyBtn: document.getElementById('addExtraKeyBtn'),
  extraKeysList: document.getElementById('extraKeysList'),

  openArchBtn: document.getElementById('openArchBtn'),
  closeArchBtn: document.getElementById('closeArchBtn'),
  archModal: document.getElementById('archModal'),
  recheckHealthBtn: document.getElementById('recheckHealthBtn'),
  focusModeBtn: document.getElementById('focusModeBtn'),

  filterPills: document.getElementById('filterPills'),
  sortSelect: document.getElementById('sortSelect'),
  quickModelSelect: document.getElementById('quickModelSelect'),
  modelStrip: document.getElementById('modelStrip'),

  alertBanner: document.getElementById('alertBanner'),
  alertTitle: document.getElementById('alertTitle'),
  alertMessage: document.getElementById('alertMessage'),
  resumeNowBtn: document.getElementById('resumeNowBtn'),
  useEdgeInsteadBtn: document.getElementById('useEdgeInsteadBtn'),
  pauseDownloadBtn: document.getElementById('pauseDownloadBtn'),
  fallbackSpeechBtn: document.getElementById('fallbackSpeechBtn'),
  dismissAlertBtn: document.getElementById('dismissAlertBtn'),
  recoverBanner: document.getElementById('recoverBanner'),
  recoverText: document.getElementById('recoverText'),
  recoverSessionBtn: document.getElementById('recoverSessionBtn'),
  discardSessionBtn: document.getElementById('discardSessionBtn'),

  scriptInput: document.getElementById('scriptInput'),
  clearTextBtn: document.getElementById('clearTextBtn'),
  convertedBox: document.getElementById('convertedBox'),
  convertedText: document.getElementById('convertedText'),
  directorPanel: document.getElementById('directorPanel'),
  directorMeta: document.getElementById('directorMeta'),
  voiceLockBadge: document.getElementById('voiceLockBadge'),
  resetAudioCacheBtn: document.getElementById('resetAudioCacheBtn'),
  directorList: document.getElementById('directorList'),
  clearDirectorBtn: document.getElementById('clearDirectorBtn'),
  reanalyzeBtn: document.getElementById('reanalyzeBtn'),
  retryFailedBtn: document.getElementById('retryFailedBtn'),
  joinCompletedBtn: document.getElementById('joinCompletedBtn'),
  singleKeyNote: document.getElementById('singleKeyNote'),
  analyzeBtn: document.getElementById('analyzeBtn'),
  charCount: document.getElementById('charCount'),
  chunkEstimate: document.getElementById('chunkEstimate'),
  generateBtn: document.getElementById('generateBtn'),
  genSpinner: document.getElementById('genSpinner'),
  generateBtnLabel: document.getElementById('generateBtnLabel'),
  autoPilotBtn: document.getElementById('autoPilotBtn'),
  autoPilotSpinner: document.getElementById('autoPilotSpinner'),
  autoPilotBtnLabel: document.getElementById('autoPilotBtnLabel'),
  cancelGenBtn: document.getElementById('cancelGenBtn'),

  langMlBtn: document.getElementById('langMlBtn'),
  langEnBtn: document.getElementById('langEnBtn'),
  transliterateRow: document.getElementById('transliterateRow'),
  autoTransliterateToggle: document.getElementById('autoTransliterateToggle'),
  geminiModelSection: document.getElementById('geminiModelSection'),
  geminiModelSelect: document.getElementById('geminiModelSelect'),
  directorBrainSelect: document.getElementById('directorBrainSelect'),
  kokoroSection: document.getElementById('kokoroSection'),
  kokoroStatusText: document.getElementById('kokoroStatusText'),
  kokoroProgressWrap: document.getElementById('kokoroProgressWrap'),
  kokoroProgressBar: document.getElementById('kokoroProgressBar'),
  indicParlerSection: document.getElementById('indicParlerSection'),
  parlerGpuStatus: document.getElementById('parlerGpuStatus'),
  unloadGpuBtn: document.getElementById('unloadGpuBtn'),
  parlerDescriptionInput: document.getElementById('parlerDescriptionInput'),
  parlerPresets: document.getElementById('parlerPresets'),
  edgeFallbackToggle: document.getElementById('edgeFallbackToggle'),
  sanitizeToggle: document.getElementById('sanitizeToggle'),
  previewVoiceBtn: document.getElementById('previewVoiceBtn'),
  voiceSelect: document.getElementById('voiceSelect'),
  styleSection: document.getElementById('styleSection'),
  styleInput: document.getElementById('styleInput'),
  clearStyleBtn: document.getElementById('clearStyleBtn'),
  stylePresets: document.getElementById('stylePresets'),
  styleModeHint: document.getElementById('styleModeHint'),
  speedSlider: document.getElementById('speedSlider'),
  speedValue: document.getElementById('speedValue'),
  pitchRow: document.getElementById('pitchRow'),
  pitchSlider: document.getElementById('pitchSlider'),
  pitchValue: document.getElementById('pitchValue'),

  bridgeSection: document.getElementById('bridgeSection'),
  bridgeSectionTitle: document.getElementById('bridgeSectionTitle'),
  bridgeSectionHint: document.getElementById('bridgeSectionHint'),
  bridgeEndpointInput: document.getElementById('bridgeEndpointInput'),
  cloningSlot: document.getElementById('cloningSlot'),
  refAudioInput: document.getElementById('refAudioInput'),
  refAudioName: document.getElementById('refAudioName'),
  refTextInput: document.getElementById('refTextInput'),

  laptopSection: document.getElementById('laptopSection'),
  localEndpointInput: document.getElementById('localEndpointInput'),
  checkLocalBtn: document.getElementById('checkLocalBtn'),
  localStatusText: document.getElementById('localStatusText'),
  activeModelSummary: document.getElementById('activeModelSummary'),

  audioEl: document.getElementById('audioEl'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  currentTime: document.getElementById('currentTime'),
  totalDuration: document.getElementById('totalDuration'),
  waveformCanvas: document.getElementById('waveformCanvas'),
  seekBar: document.getElementById('seekBar'),
  playbackRateSelect: document.getElementById('playbackRateSelect'),
  volumeSlider: document.getElementById('volumeSlider'),
  downloadBtn: document.getElementById('downloadBtn'),
  toggleHistoryBtn: document.getElementById('toggleHistoryBtn'),
  historyCount: document.getElementById('historyCount'),
  historyDrawer: document.getElementById('historyDrawer'),
  historyList: document.getElementById('historyList'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),

  diagStatus: document.getElementById('diagStatus'),
  diagConfigured: document.getElementById('diagConfigured'),
  diagKeyFormat: document.getElementById('diagKeyFormat'),
  diagCode: document.getElementById('diagCode'),
  diagActiveModel: document.getElementById('diagActiveModel'),
  diagMessage: document.getElementById('diagMessage'),
  diagModelsList: document.getElementById('diagModelsList')
};

const visualizer = new WaveformVisualizer(el.waveformCanvas);

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {
    // ignore storage quota errors
  }
}

function getSelectedModel() {
  return MODELS.find((m) => m.id === state.selectedModelId) || MODELS[0];
}

function showAlert(title, message, { waiting = false, showEdge = false, showPause = false } = {}) {
  el.alertTitle.textContent = title;
  el.alertMessage.textContent = message;
  el.alertBanner.classList.toggle('is-waiting', waiting);
  if (el.resumeNowBtn) el.resumeNowBtn.classList.toggle('hidden', !waiting);
  if (el.useEdgeInsteadBtn) el.useEdgeInsteadBtn.classList.toggle('hidden', !showEdge);
  if (el.pauseDownloadBtn) el.pauseDownloadBtn.classList.toggle('hidden', !showPause);
  // In Gemini mode, do NOT push Browser Native Speech as primary error action
  if (el.fallbackSpeechBtn) {
    const isGemini = getSelectedModel().engineType === 'gemini-proxy';
    el.fallbackSpeechBtn.classList.toggle('hidden', isGemini);
  }
  el.alertBanner.classList.remove('hidden');
}

function getCurrentVoiceFingerprint() {
  const model = getSelectedModel();
  if (model.engineType === 'gemini-proxy') {
    const activeModel = state.selectedGeminiModel || state.apiHealth.activeTtsModel || 'gemini-2.5-flash-preview-tts';
    return {
      engine: 'gemini-tts',
      model: activeModel,
      voice: state.voice || 'Kore'
    };
  }
  if (model.id === 'elevenlabs-tts') {
    if (state.elInfo.ok) {
      return { text: 'ElevenLabs Ready', cls: 'badge-ready' };
    }
    if (state.elInfo.configured) {
      return { text: 'Add Credits', cls: 'badge-offline' };
    }
    return { text: 'Add Key', cls: 'badge-phase2' };
  }
  if (model.id === 'groq-tts') {
    const g = state.providers && state.providers.groq;
    if (g && g.configured && Array.isArray(g.availableTtsModels) && g.availableTtsModels.length > 0) {
      return { text: 'Groq Ready', cls: 'badge-ready' };
    }
    if (g && g.configured) return { text: 'Groq (No TTS)', cls: 'badge-bridge' };
    return { text: 'No Groq Key', cls: 'badge-phase2' };
  }
  if (model.engineType === 'online-bridge') {
    const hf = state.providers && state.providers.hf;
    if (hf && hf.ready) return { text: 'HF Ready', cls: 'badge-ready' };
    return { text: model.badge, cls: 'badge-bridge' };
  }
  if (model.id === 'edge-tts-local') {
    return {
      engine: 'edge-tts-local',
      model: 'edge-tts',
      voice: state.edgeVoiceId || 'default'
    };
  }
  if (model.id === 'indic-parler-local') {
    return {
      engine: 'indic-parler-local',
      model: 'indic-parler-tts',
      voice: state.parlerSpeaker || 'Anjali'
    };
  }
  return {
    engine: model.engineType,
    model: model.id,
    voice: state.browserVoiceURI || 'default'
  };
}

function fingerprintMatches(fpA, fpB) {
  if (!fpA || !fpB) return false;
  return fpA.engine === fpB.engine && fpA.model === fpB.model && fpA.voice === fpB.voice;
}

function clearMismatchedSceneBlobs(scenes, currentFp) {
  if (!Array.isArray(scenes)) return 0;
  let cleared = 0;
  for (const s of scenes) {
    if (s && s.blob && !fingerprintMatches(s.voiceFingerprint, currentFp)) {
      s.blob = null;
      s.status = 'pending';
      s.modelUsed = '';
      s.keySlot = '';
      s.voiceFingerprint = null;
      cleared += 1;
    }
  }
  return cleared;
}

function formatVoiceLockLabel(fp) {
  if (!fp) return 'Voice locked: —';
  if (fp.engine === 'gemini-tts') {
    return `Voice locked: ${fp.voice} (Gemini TTS · ${fp.model.replace(/^gemini-/, '')})`;
  }
  if (fp.engine === 'edge-tts-local') {
    return `Voice locked: ${fp.voice} (edge-tts Local)`;
  }
  if (fp.engine === 'indic-parler-local') {
    return `Voice locked: ${fp.voice} (Indic Parler-TTS Local GPU)`;
  }
  return `Voice locked: ${fp.voice} (${fp.engine})`;
}

function hideAlert() {
  el.alertBanner.classList.remove('is-waiting');
  if (el.resumeNowBtn) el.resumeNowBtn.classList.add('hidden');
  if (el.useEdgeInsteadBtn) el.useEdgeInsteadBtn.classList.add('hidden');
  if (el.pauseDownloadBtn) el.pauseDownloadBtn.classList.add('hidden');
  el.alertBanner.classList.add('hidden');
}

function updateCounts() {
  const raw = el.scriptInput.value;
  const prepared = state.sanitizeForSpeech ? sanitizeTextForSpeech(raw) : raw.trim();
  const limit = getRecommendedChunkSize(prepared);
  const chunks = chunkText(prepared);
  el.charCount.textContent = `${raw.length.toLocaleString()} chars`;
  if (chunks.length === 0) {
    el.chunkEstimate.textContent = '0 chunks';
  } else {
    el.chunkEstimate.textContent =
      chunks.length === 1
        ? `1 chunk (≤${limit})`
        : `${chunks.length} chunks (≤${limit})`;
  }
  updateEstimatorAndLock();
}

function getActiveElevenLabsVoiceId() {
  const custom = (state.elCustomVoiceId || '').trim();
  return custom || state.elVoiceId || '';
}

function getElevenLabsModelCostFactor(modelId) {
  const found = (state.elInfo.models || []).find((m) => m.modelId === modelId);
  if (found && Number.isFinite(Number(found.costFactor))) return Number(found.costFactor);
  const id = String(modelId || '').toLowerCase();
  if (id.includes('flash') || id.includes('turbo')) return 0.5;
  return 1.0;
}

function updateEstimatorAndLock() {
  if (!el.estimatorBar || !el.estRemaining || !el.estCost) return;
  const model = getSelectedModel();
  const raw = el.scriptInput ? el.scriptInput.value : '';
  const prepared = state.sanitizeForSpeech ? sanitizeTextForSpeech(raw) : raw.trim();
  const len = prepared.length;
  const estDurationSec = len > 0 ? Math.max(1, Math.round(len / 13.5)) : 0;

  let overallLabel = 'Overall: Unlimited (Free)';
  let usedLabel = 'Used: 0 credits';
  let remainingLabel = 'Remaining: Unlimited';
  let costLabel = len > 0 ? `This script: 0 credits · ${len.toLocaleString()} chars · ~${estDurationSec}s` : 'This script: 0 credits';
  let progressPct = 100;
  let progressClass = '';
  let locked = false;
  let lockProvider = null;
  let canSwitchHalf = false;

  if (model.engineType === 'elevenlabs-proxy') {
    const factor = getElevenLabsModelCostFactor(state.elModelId);
    const estCredits = len > 0 ? Math.ceil(len * factor) : 0;
    const chunks = chunkText(prepared, 1000);
    const pool = state.elInfo.keyPool || [];
    const totalLimit = Number(state.elInfo.totalCharacterLimit) || 0;
    const totalUsed = Number(state.elInfo.totalCharacterCount) || 0;
    const remaining = Number(state.elInfo.totalRemainingCredits) || 0;
    const activeKeys = pool.filter((k) => k.status === 'ready').length;

    overallLabel = `Overall: ${totalLimit.toLocaleString()} credits`;
    usedLabel = `Used: ${totalUsed.toLocaleString()} credits`;
    remainingLabel =
      pool.length === 0
        ? 'Remaining: 0 keys configured'
        : `Remaining: ${remaining.toLocaleString()} credits (${activeKeys} key${activeKeys === 1 ? '' : 's'})`;
    costLabel =
      len > 0
        ? `This script: ~${estCredits.toLocaleString()} cr (${len.toLocaleString()} chars × ${factor}x · ${chunks.length} chunk${chunks.length === 1 ? '' : 's'} · ~${estDurationSec}s)`
        : 'This script: 0 credits';

    progressPct = totalLimit > 0 ? Math.max(0, Math.min(100, Math.round((remaining / totalLimit) * 100))) : 0;
    if (progressPct < 20) progressClass = 'is-amber';

    if (pool.length === 0 || activeKeys === 0) {
      locked = true;
      lockProvider = 'elevenlabs';
      progressClass = 'is-rose';
    } else if (estCredits > remaining) {
      locked = true;
      lockProvider = 'elevenlabs';
      progressClass = 'is-rose';
      if (factor > 0.5 && Math.ceil(len * 0.5) <= remaining) {
        canSwitchHalf = true;
      }
    }
  } else if (model.engineType === 'gemini-proxy') {
    const pool = Array.isArray(state.apiHealth.keyPool) ? state.apiHealth.keyPool : [];
    const valid = pool.filter((k) => k.status !== 'invalid');
    const chunks = chunkText(prepared);
    const activeModel = state.selectedGeminiModel || state.apiHealth.activeTtsModel || 'gemini-2.5-flash-preview-tts';
    const readyNow = valid.filter((k) => !(k.cooldownModels && k.cooldownModels[activeModel] > 0)).length;
    const estTokens = Math.ceil(len / 3.2);
    overallLabel = `Overall: ${pool.length} Key(s) Pool (Free Tier)`;
    usedLabel = `Used: ${state.sessionChars.toLocaleString()} chars / ${state.sessionCalls} calls`;
    remainingLabel = `Remaining: ${readyNow}/${valid.length} keys ready`;
    costLabel = len > 0 ? `This script: ${len.toLocaleString()} chars · ${chunks.length} call(s) · ~${estTokens} tok · ~${estDurationSec}s` : 'This script: 0 chars';
    progressPct = valid.length > 0 ? Math.round((readyNow / valid.length) * 100) : 0;
    if (progressPct < 50 && progressPct > 0) progressClass = 'is-amber';
    if (valid.length === 0 && state.apiHealth.statusCode !== null) {
      locked = true;
      lockProvider = 'gemini';
      progressClass = 'is-rose';
    }
  } else if (model.engineType === 'groq-proxy') {
    const gr = (state.providers && state.providers.groq) || {};
    const estTokens = Math.ceil(len / 4);
    overallLabel = `Overall: ${gr.keyCount || 0} Groq Key(s)`;
    usedLabel = `Used: session tracked`;
    remainingLabel = gr.configured ? `Remaining: Active` : 'Remaining: 0 keys configured';
    costLabel = len > 0 ? `This script: ${len.toLocaleString()} chars · ~${estTokens} tok · ~${estDurationSec}s` : 'This script: 0 chars';
    progressPct = gr.configured ? 100 : 0;
    if (!gr.configured && state.apiHealth.statusCode !== null) {
      locked = true;
      lockProvider = 'groq';
      progressClass = 'is-rose';
    }
  } else if (model.engineType === 'online-bridge') {
    const hf = (state.providers && state.providers.hf) || {};
    const chunks = chunkText(prepared);
    overallLabel = `Overall: ${hf.keyCount || 0} HF Token(s) · Shared ZeroGPU`;
    usedLabel = `Used: shared queue`;
    remainingLabel = hf.ready ? `Remaining: Ready` : 'Remaining: Token not configured';
    costLabel = len > 0 ? `This script: ${len.toLocaleString()} chars · ${chunks.length} chunk(s) · ~${estDurationSec}s` : 'This script: 0 chars';
    progressPct = hf.ready ? 100 : 0;
  }

  if (el.estOverall) el.estOverall.textContent = overallLabel;
  if (el.estUsed) el.estUsed.textContent = usedLabel;
  el.estRemaining.textContent = remainingLabel;
  el.estCost.textContent = costLabel;
  if (el.estProgressFill) {
    el.estProgressFill.style.width = `${progressPct}%`;
    el.estProgressFill.className = `progress-fill${progressClass ? ' ' + progressClass : ''}`;
  }
  el.estimatorBar.classList.toggle('is-locked', locked);
  if (el.estAddKeyBtn) {
    el.estAddKeyBtn.classList.toggle('hidden', !locked);
    el.estAddKeyBtn.dataset.provider = lockProvider || 'elevenlabs';
  }
  if (el.estSwitchHalfBtn) {
    el.estSwitchHalfBtn.classList.toggle('hidden', !canSwitchHalf);
  }

  if (!state.isGenerating) {
    el.generateBtn.disabled = locked;
    if (el.autoPilotBtn) el.autoPilotBtn.disabled = locked;
    el.generateBtnLabel.textContent = locked ? '🔒 Limit / No Key' : 'Generate Speech';
    if (el.autoPilotBtnLabel) {
      el.autoPilotBtnLabel.textContent = locked ? '🔒 Auto-Pilot Locked' : 'Auto-Pilot (Full Script → Audio)';
    }
  }
}

function getBadgeForModel(model) {
  if (model.id === 'gemini-tts') {
    if (state.apiHealth.ok) return { text: 'API Ready', cls: 'badge-ready' };
    if (state.apiHealth.statusCode === null) return { text: 'Checking…', cls: 'badge-phase2' };
    return { text: 'API Offline', cls: 'badge-offline' };
  }
  if (model.id === 'elevenlabs-tts') {
    if (state.elInfo.ok) {
      return { text: 'ElevenLabs Ready', cls: 'badge-ready' };
    }
    if (state.elInfo.configured) {
      return { text: 'Add Credits', cls: 'badge-offline' };
    }
    return { text: 'Add Key', cls: 'badge-phase2' };
  }
  if (model.id === 'groq-tts') {
    const g = state.providers && state.providers.groq;
    if (g && g.configured && Array.isArray(g.availableTtsModels) && g.availableTtsModels.length > 0) {
      return { text: 'Groq Ready', cls: 'badge-ready' };
    }
    if (g && g.configured) return { text: 'Groq (No TTS)', cls: 'badge-bridge' };
    return { text: 'No Groq Key', cls: 'badge-phase2' };
  }
  if (model.engineType === 'online-bridge') {
    const hf = state.providers && state.providers.hf;
    if (hf && hf.ready) return { text: 'HF Ready', cls: 'badge-ready' };
    return { text: model.badge, cls: 'badge-bridge' };
  }
  if (model.id === 'edge-tts-local') {
    if (state.edgeLocalOnline) return { text: 'Local Ready', cls: 'badge-ready' };
    return { text: 'Offline · :8010', cls: 'badge-phase2' };
  }
  if (model.id === 'indic-parler-local') {
    if (typeof window !== 'undefined' && window.location && window.location.protocol === 'https:') {
      return { text: 'Laptop Local Only', cls: 'badge-phase2' };
    }
    if (state.parlerLocalOnline) return { text: 'Local GPU Ready', cls: 'badge-ready' };
    return { text: 'Offline · :8010', cls: 'badge-phase2' };
  }
  if (model.badgeKind === 'ready') return { text: model.badge, cls: 'badge-ready' };
  if (model.badgeKind === 'bridge') return { text: model.badge, cls: 'badge-bridge' };
  return { text: model.badge, cls: 'badge-phase2' };
}

function renderModels() {
  const list = filterAndSortModels(MODELS, {
    filter: state.filter,
    sort: state.sort,
    apiOnline: state.apiHealth.ok || state.apiHealth.statusCode === null,
    edgeLocalOnline: state.edgeLocalOnline,
    parlerLocalOnline: state.parlerLocalOnline
  });

  // Update quick dropdown
  el.quickModelSelect.innerHTML = '';
  for (const model of list) {
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = `${model.name} (${model.subtitle})`;
    if (model.id === state.selectedModelId) opt.selected = true;
    el.quickModelSelect.appendChild(opt);
  }

  // Render strip cards
  el.modelStrip.innerHTML = '';
  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'field-hint';
    empty.textContent = 'No models match this filter.';
    el.modelStrip.appendChild(empty);
    return;
  }

  for (const model of list) {
    const badge = getBadgeForModel(model);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `model-card${model.id === state.selectedModelId ? ' selected' : ''}`;
    card.innerHTML = `
      <div class="model-card-top">
        <span class="model-name">${escapeHtml(model.name)}</span>
        <span class="badge ${badge.cls}">${escapeHtml(badge.text)}</span>
      </div>
      <div class="model-meta">${escapeHtml(model.engine)} · ${escapeHtml(model.languagesLabel)}</div>
    `;
    card.addEventListener('click', () => selectModel(model.id));
    el.modelStrip.appendChild(card);
  }
}

function selectModel(modelId) {
  state.selectedModelId = modelId;
  hideAlert();
  renderModels();
  renderInspector();
  updateEstimatorAndLock();
}

function renderVoiceOptions() {
  const model = getSelectedModel();
  el.voiceSelect.innerHTML = '';
  const voiceLabelEl = document.querySelector('label[for="voiceSelect"]');
  if (voiceLabelEl && model.id !== 'elevenlabs-tts') {
    voiceLabelEl.textContent = 'Voice';
  }

  if (model.engineType === 'browser-native') {
    const voices = browserSpeech.getVoices();
    if (voices.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'System Default Voice';
      el.voiceSelect.appendChild(opt);
      return;
    }
    for (const v of voices) {
      const opt = document.createElement('option');
      opt.value = v.voiceURI;
      opt.textContent = `${v.name} (${v.lang})`;
      if (v.voiceURI === state.browserVoiceURI) opt.selected = true;
      el.voiceSelect.appendChild(opt);
    }
    return;
  }

  if (model.id === 'indic-parler-local') {
    const speakers = state.parlerSpeakers || [];
    const preferred =
      state.parlerSpeaker ||
      (speakers.find((s) => s.language === state.language) || speakers[0] || { id: 'Anjali' }).id;
    state.parlerSpeaker = preferred;
    for (const sp of speakers) {
      const opt = document.createElement('option');
      opt.value = sp.id;
      opt.textContent = sp.name;
      if (sp.id === preferred) opt.selected = true;
      el.voiceSelect.appendChild(opt);
    }
    return;
  }

  if (model.id === 'edge-tts-local') {
    const voices = state.edgeVoices || [];
    if (voices.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = state.edgeLocalOnline ? 'Default edge-tts voice' : 'Start localhost:8000 first';
      el.voiceSelect.appendChild(opt);
      return;
    }
    const preferred =
      state.edgeVoiceId ||
      (voices.find((v) => v.locale.startsWith(state.language === 'ml' ? 'ml-IN' : 'en-')) || voices[0]).id;
    state.edgeVoiceId = preferred;
    for (const v of voices) {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = `${v.id} (${v.gender})`;
      if (v.id === preferred) opt.selected = true;
      el.voiceSelect.appendChild(opt);
    }
    return;
  }

  if (model.id === 'elevenlabs-tts') {
    const allVoices = Array.isArray(state.elInfo.voices) ? state.elInfo.voices : [];
    const voiceLabelEl = document.querySelector('label[for="voiceSelect"]');
    if (voiceLabelEl) {
      voiceLabelEl.textContent = allVoices.length > 0 ? `Voice (${allVoices.length})` : 'Voice';
    }
    const q = String(state.elVoiceSearch || '').trim().toLowerCase();
    // NEVER filter out ElevenLabs voices by Malayalam — multilingual voices speak Malayalam natively!
    const voices = q
      ? allVoices.filter((v) =>
          `${v.name || ''} ${v.accent || ''} ${v.gender || ''} ${v.category || ''} ${v.useCase || ''} ${v.description || ''}`
            .toLowerCase()
            .includes(q)
        )
      : allVoices;

    if (allVoices.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.disabled = true;
      opt.selected = true;
      opt.textContent = state.elInfo.configured ? 'Loading ElevenLabs voices…' : 'Add ElevenLabs key in Key Pool';
      el.voiceSelect.appendChild(opt);
      return;
    }

    if (voices.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.disabled = true;
      opt.selected = true;
      opt.textContent = `No voices match "${q}" — clear filter`;
      el.voiceSelect.appendChild(opt);
      return;
    }

    if (!state.elVoiceId || !allVoices.some((v) => v.voiceId === state.elVoiceId)) {
      state.elVoiceId = allVoices[0].voiceId;
    }
    let selectedAssigned = false;
    for (const v of voices) {
      const opt = document.createElement('option');
      opt.value = v.voiceId;
      const genderCap = v.gender ? v.gender.charAt(0).toUpperCase() + v.gender.slice(1) : '';
      const accentCap = v.accent ? v.accent.charAt(0).toUpperCase() + v.accent.slice(1) : '';
      const meta = [genderCap, accentCap].filter(Boolean).join(' · ');
      const shortName = String(v.name || '').split(' - ')[0].trim() || v.name;
      opt.textContent = meta ? `${shortName} — ${meta}` : v.name;
      if (v.voiceId === state.elVoiceId) {
        opt.selected = true;
        selectedAssigned = true;
      }
      el.voiceSelect.appendChild(opt);
    }
    if (!selectedAssigned && voices.length > 0) {
      el.voiceSelect.selectedIndex = 0;
      state.elVoiceId = voices[0].voiceId;
    }
    return;
  }

  if (model.id === 'groq-tts') {
    for (const v of groqProxy.GROQ_VOICES) {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = `${v.label} — ${v.style}`;
      if (v.id === state.groqVoice) opt.selected = true;
      el.voiceSelect.appendChild(opt);
    }
    return;
  }

  if (model.engineType === 'kokoro-browser') {
    for (const v of browserKokoro.KOKORO_VOICES) {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = v.label;
      if (v.id === state.kokoroVoice) opt.selected = true;
      el.voiceSelect.appendChild(opt);
    }
    return;
  }

  for (const v of GEMINI_VOICES) {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = `${v.label} — ${v.style}`;
    if (v.id === state.voice) opt.selected = true;
    el.voiceSelect.appendChild(opt);
  }
}

const VERIFIED_TAG_MODELS = new Set([
  'gemini-2.5-flash-preview-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts'
]);

function updateStyleModeHint() {
  if (!el.styleModeHint) return;
  const model = getSelectedModel();
  if (model.engineType !== 'gemini-proxy') {
    el.styleModeHint.textContent =
      model.id === 'edge-tts-local'
        ? 'Style presets map to edge-tts rate & pitch prosody.'
        : 'Delivery style presets apply to Gemini TTS & edge-tts Local.';
    return;
  }
  const active = state.selectedGeminiModel || state.apiHealth.activeTtsModel || 'gemini-2.5-flash-preview-tts';
  if (VERIFIED_TAG_MODELS.has(active)) {
    el.styleModeHint.textContent = `Style tag mode active on ${active} (Whisper-verified zero leak).`;
  } else {
    el.styleModeHint.textContent = `Pure Malayalam safety mode on ${active} — switch to gemini-2.5-flash-preview-tts or gemini-3.8-flash-tts for live delivery tags.`;
  }
}

function renderGeminiModelOptions() {
  if (!el.geminiModelSelect) return;
  const active = state.apiHealth.activeTtsModel || 'gemini-2.5-flash-preview-tts';
  const avail = Array.isArray(state.apiHealth.availableTtsModels)
    ? state.apiHealth.availableTtsModels
    : [];

  const options = avail.length > 0 ? [...new Set(avail)] : [active];
  if (!options.includes(active)) {
    options.unshift(active);
  }
  if (!state.selectedGeminiModel || !options.includes(state.selectedGeminiModel)) {
    state.selectedGeminiModel = active;
  }

  el.geminiModelSelect.innerHTML = '';
  for (const modelId of options) {
    const opt = document.createElement('option');
    opt.value = modelId;
    opt.textContent = modelId === active ? `${modelId} (default)` : modelId;
    if (modelId === state.selectedGeminiModel) opt.selected = true;
    el.geminiModelSelect.appendChild(opt);
  }
}

function renderInspector() {
  const model = getSelectedModel();

  el.langMlBtn.classList.toggle('active', state.language === 'ml');
  el.langEnBtn.classList.toggle('active', state.language === 'en');
  el.transliterateRow.classList.toggle(
    'hidden',
    !(state.language === 'ml' && model.engineType === 'gemini-proxy')
  );
  const isElevenLabs = model.engineType === 'elevenlabs-proxy';
  if (el.elevenlabsSection) {
    el.elevenlabsSection.classList.toggle('hidden', !isElevenLabs);
    if (isElevenLabs) {
      renderElevenLabsControls();
    }
  }
  // Group Voice dropdown + Preview cleanly inside ElevenLabs Studio block when selected
  if (el.voiceBlock && el.elVoiceSlotMount && el.voiceSection) {
    if (isElevenLabs) {
      if (el.voiceBlock.parentElement !== el.elVoiceSlotMount) {
        el.elVoiceSlotMount.appendChild(el.voiceBlock);
      }
    } else if (el.voiceBlock.parentElement !== el.voiceSection) {
      el.voiceSection.insertBefore(el.voiceBlock, el.voiceSection.firstChild);
    }
  }
  // Eliminate duplicate Speed slider when ElevenLabs Studio (which has its own Speed slider) is active
  if (el.genericSpeedSection) {
    el.genericSpeedSection.classList.toggle('hidden', isElevenLabs);
  }
  el.geminiModelSection.classList.toggle('hidden', model.engineType !== 'gemini-proxy');
  if (el.kokoroSection) {
    el.kokoroSection.classList.toggle('hidden', model.engineType !== 'kokoro-browser');
  }
  if (el.directorBrainSelect) {
    el.directorBrainSelect.value = state.directorBrain || 'auto';
  }
  renderGeminiModelOptions();
  updateStyleModeHint();
  updateAudioTagsBarVisibility();

  el.styleSection.classList.toggle('hidden', !model.supportsStyle);
  el.pitchRow.classList.toggle('hidden', model.engineType !== 'browser-native');
  el.pitchSlider.classList.toggle('hidden', model.engineType !== 'browser-native');

  const isBridge = model.engineType === 'online-bridge';
  el.bridgeSection.classList.toggle('hidden', !isBridge);
  if (isBridge) {
    el.bridgeSectionTitle.textContent = `${model.name} Bridge Settings`;
    el.bridgeEndpointInput.value = state.bridgeUrls[model.id] || '';
    el.cloningSlot.classList.toggle('hidden', !model.supportsCloning);
  }

  const isLocal = model.engineType === 'laptop-direct';
  el.laptopSection.classList.toggle('hidden', !isLocal);

  const isParler = model.id === 'indic-parler-local';
  if (el.indicParlerSection) {
    el.indicParlerSection.classList.toggle('hidden', !isParler);
    if (isParler) {
      renderIndicParlerControls();
    }
  }

  renderVoiceOptions();

  el.activeModelSummary.innerHTML = `
    <strong>${escapeHtml(model.name)}</strong> · ${escapeHtml(model.engine)}<br />
    ${escapeHtml(model.description)}
  `;
}

const PARLER_STYLE_PRESETS = [
  { label: 'Clear Studio', text: 'voice is clear, crisp, and studio quality with moderate pace and natural pitch.' },
  { label: 'Warm Storyteller', text: 'voice is warm, expressive, and engaging like a friendly storyteller in a quiet room.' },
  { label: 'Energetic Teacher', text: 'voice is energetic, encouraging, and clear with lively pacing and bright intonation.' },
  { label: 'Calm Documentary', text: 'voice is calm, steady, and measured like a professional documentary narrator.' },
  { label: 'Deep Dramatic', text: 'voice is deep, resonant, and slightly slower with dramatic emphasis.' },
  { label: 'Soft Emotional', text: 'voice is soft, gentle, and heartfelt with warm emotional tone.' }
];

function renderIndicParlerControls() {
  if (el.parlerGpuStatus) {
    if (typeof window !== 'undefined' && window.location && window.location.protocol === 'https:') {
      el.parlerGpuStatus.textContent = 'Laptop Local Only — run start-local-backend.bat locally.';
    } else if (!state.parlerLocalOnline) {
      el.parlerGpuStatus.textContent = 'Offline — start local_backend (localhost:8010).';
    } else {
      const gpuLabel = state.parlerGpuName || 'CPU';
      const vramLabel = state.parlerVramTotalMb
        ? `${state.parlerVramAllocMb}/${state.parlerVramTotalMb} MB VRAM`
        : 'CPU mode';
      const loadLabel = state.parlerLoaded ? 'Model Loaded' : 'Idle (0 VRAM)';
      el.parlerGpuStatus.textContent = `${gpuLabel} · ${vramLabel} · ${loadLabel}`;
    }
  }
  if (el.unloadGpuBtn) {
    el.unloadGpuBtn.disabled = !state.parlerLocalOnline || !state.parlerLoaded;
  }
  if (el.parlerDescriptionInput) {
    el.parlerDescriptionInput.value = state.parlerDescription || '';
  }
  if (el.parlerPresets && el.parlerPresets.childElementCount === 0) {
    for (const preset of PARLER_STYLE_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        const speaker = state.parlerSpeaker || 'Anjali';
        const fullDesc = `${speaker}'s ${preset.text}`;
        state.parlerDescription = fullDesc;
        if (el.parlerDescriptionInput) el.parlerDescriptionInput.value = fullDesc;
        savePrefs();
      });
      el.parlerPresets.appendChild(btn);
    }
  }
}

function syncActiveStyleChip() {
  if (!el.stylePresets) return;
  const current = String(state.style || '').trim().toLowerCase();
  for (const chip of el.stylePresets.querySelectorAll('.chip')) {
    const val = String(chip.dataset.styleValue || '').trim().toLowerCase();
    chip.classList.toggle('active', Boolean(current) && val === current);
  }
}

function renderStylePresets() {
  el.stylePresets.innerHTML = '';
  for (const preset of STYLE_PRESETS) {
    const value = typeof preset === 'string' ? preset : preset.value;
    const label = typeof preset === 'string' ? preset : preset.label;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = label;
    chip.title = value;
    chip.dataset.styleValue = value;
    chip.addEventListener('click', () => {
      el.styleInput.value = value;
      state.style = value;
      savePrefs();
      syncActiveStyleChip();
    });
    el.stylePresets.appendChild(chip);
  }
  if (el.styleInput && state.style) {
    el.styleInput.value = state.style;
  }
  syncActiveStyleChip();
}

function renderHealthUI() {
  const h = state.apiHealth;
  el.healthDot.className = 'dot';
  if (h.ok) {
    el.healthDot.classList.add('dot-emerald');
    el.healthText.textContent = 'API Ready';
  } else if (h.statusCode === null) {
    el.healthDot.classList.add('dot-zinc');
    el.healthText.textContent = 'Checking API…';
  } else if (h.configured) {
    el.healthDot.classList.add('dot-amber');
    el.healthText.textContent = `API Issue (${h.statusCode})`;
  } else {
    el.healthDot.classList.add('dot-rose');
    el.healthText.textContent = 'API Not Configured';
  }

  el.diagStatus.textContent = h.ok ? 'Online & Ready' : 'Offline / Attention';
  el.diagConfigured.textContent = h.configured ? 'Yes' : 'No';
  el.diagKeyFormat.textContent = h.keyFormat || 'none';
  el.diagCode.textContent = h.statusCode !== null ? String(h.statusCode) : '—';
  el.diagActiveModel.textContent = h.activeTtsModel || '—';
  el.diagMessage.textContent = h.message || '';

  el.diagModelsList.innerHTML = '';
  if (Array.isArray(h.availableTtsModels) && h.availableTtsModels.length > 0) {
    for (const name of h.availableTtsModels) {
      const span = document.createElement('span');
      span.className = 'model-tag';
      span.textContent = name;
      el.diagModelsList.appendChild(span);
    }
  } else {
    el.diagModelsList.textContent = 'No TTS models reported.';
  }
}

function maskLocalKey(raw) {
  const s = String(raw || '').trim();
  return s.length >= 4 ? `…${s.slice(-4)}` : '…****';
}

function pickBestElevenLabsModelForLang(models, lang) {
  if (!Array.isArray(models) || models.length === 0) return 'eleven_v4_turbo';
  if (lang === 'ml') {
    for (const pref of ['eleven_v4_turbo', 'eleven_v4', 'eleven_v3', 'eleven_multilingual_v2']) {
      if (models.some((m) => m.modelId === pref)) return pref;
    }
  }
  return models[0].modelId;
}

function updateAudioTagsBarVisibility() {
  if (!el.audioTagsBar) return;
  const model = getSelectedModel();
  const show = model.engineType === 'elevenlabs-proxy' || model.engineType === 'gemini-proxy';
  el.audioTagsBar.classList.toggle('hidden', !show);
  if (el.audioTagModelNote) {
    if (model.engineType === 'elevenlabs-proxy') {
      const mObj = (state.elInfo.models || []).find((m) => m.modelId === state.elModelId);
      const supportsTags = mObj ? Boolean(mObj.supportsAudioTags) : /v4|v3/.test(state.elModelId);
      el.audioTagModelNote.classList.toggle('hidden', supportsTags);
      el.audioTagModelNote.textContent = 'Audio tags work best on Eleven v4 Turbo / v4 / v3 — tags are auto-stripped on this model.';
    } else {
      el.audioTagModelNote.classList.add('hidden');
    }
  }
}

function renderElevenLabsControls() {
  if (el.elModelSelect) {
    const models = state.elInfo.models || [];
    el.elModelSelect.innerHTML = '';
    if (models.length === 0) {
      const opt = document.createElement('option');
      opt.value = state.elModelId;
      opt.textContent = state.elModelId;
      el.elModelSelect.appendChild(opt);
    } else {
      const currentObj = models.find((m) => m.modelId === state.elModelId);
      // Auto-select Malayalam-capable model (prefer eleven_v4_turbo) when Language is ml
      if (!currentObj || (state.language === 'ml' && !currentObj.supportsMalayalam)) {
        state.elModelId = pickBestElevenLabsModelForLang(models, state.language);
      }
      for (const m of models) {
        const opt = document.createElement('option');
        opt.value = m.modelId;
        const badges = [`${m.costFactor}x`];
        if (m.supportsMalayalam) badges.push('Malayalam');
        if (m.supportsAudioTags) badges.push('Tags');
        if (!m.supportsMalayalam) badges.push('English');
        opt.textContent = `${m.name} (${badges.join(' · ')})`;
        if (m.modelId === state.elModelId) opt.selected = true;
        el.elModelSelect.appendChild(opt);
      }
    }
  }
  if (el.elCustomVoiceId) el.elCustomVoiceId.value = state.elCustomVoiceId || '';
  if (el.elStabilitySlider && el.elStabilityValue) {
    el.elStabilitySlider.value = String(state.elStability);
    el.elStabilityValue.textContent = Number(state.elStability).toFixed(2);
  }
  if (el.elSimilaritySlider && el.elSimilarityValue) {
    el.elSimilaritySlider.value = String(state.elSimilarity);
    el.elSimilarityValue.textContent = Number(state.elSimilarity).toFixed(2);
  }
  if (el.elStyleSlider && el.elStyleValue) {
    el.elStyleSlider.value = String(state.elStyle);
    el.elStyleValue.textContent = Number(state.elStyle).toFixed(2);
  }
  if (el.elSpeedSlider && el.elSpeedValue) {
    el.elSpeedSlider.value = String(state.elSpeed);
    el.elSpeedValue.textContent = `${Number(state.elSpeed).toFixed(2)}x`;
  }
  if (el.elSpeakerBoostToggle) el.elSpeakerBoostToggle.checked = Boolean(state.elSpeakerBoost);
  if (el.elFormatSelect) el.elFormatSelect.value = state.elOutputFormat;
  if (el.elLanguageSelect) el.elLanguageSelect.value = state.elLanguageCode;
  if (el.elNormSelect) el.elNormSelect.value = state.elNorm;
  if (el.elSeedInput) el.elSeedInput.value = state.elSeed;

  if (el.elCreditsHint) {
    el.elCreditsHint.textContent = state.elInfo.configured
      ? `${(state.elInfo.totalRemainingCredits || 0).toLocaleString()} / ${(state.elInfo.totalCharacterLimit || 0).toLocaleString()} credits left.`
      : 'Add an ElevenLabs key in Key Pool Manager to enable.';
  }
  updateAudioTagsBarVisibility();
}

async function refreshElevenLabsInfo() {
  try {
    const data = await elevenlabsProxy.fetchElevenLabsInfo({
      extraKeys: state.extraKeysByProvider.elevenlabs || []
    });
    state.elInfo = {
      configured: Boolean(data.configured),
      ok: Boolean(data.ok),
      totalCharacterLimit: Number(data.totalCharacterLimit) || 0,
      totalCharacterCount: Number(data.totalCharacterCount) || 0,
      totalRemainingCredits: Number(data.totalRemainingCredits) || 0,
      keyPool: Array.isArray(data.keyPool) ? data.keyPool : [],
      models: Array.isArray(data.models) ? data.models : [],
      voices: Array.isArray(data.voices) ? data.voices : []
    };
  } catch (_) {
    // non-fatal
  }
  renderModels();
  renderVoiceOptions();
  if (getSelectedModel().id === 'elevenlabs-tts') {
    renderElevenLabsControls();
  }
  renderKeyPool();
  updateEstimatorAndLock();
}

function renderProviderOverview() {
  if (!el.providerOverviewStrip) return;
  const p = state.providers || {};
  const g = p.gemini || {};
  const elp = state.elInfo || {};
  const gr = p.groq || {};
  const hf = p.hf || {};
  const chips = [
    `<span class="badge ${g.ready ? 'badge-ready' : 'badge-offline'}">Gemini: ${g.keyCount || 0} Key(s)</span>`,
    `<span class="badge ${elp.ok ? 'badge-ready' : (elp.configured ? 'badge-offline' : 'badge-phase2')}">ElevenLabs: ${elp.configured ? `${(elp.totalRemainingCredits || 0).toLocaleString()} cr` : 'Not Set'}</span>`,
    `<span class="badge ${gr.ready ? 'badge-ready' : 'badge-phase2'}">Groq: ${gr.ready ? 'Ready' : (gr.configured ? 'Configured' : 'Not Set')}</span>`,
    `<span class="badge ${hf.ready ? 'badge-ready' : 'badge-phase2'}">Hugging Face: ${hf.ready ? `Ready (${escapeHtml(hf.username || 'ok')})` : 'Not Set'}</span>`,
    `<span class="badge ${state.edgeLocalOnline ? 'badge-ready' : 'badge-phase2'}">edge-tts: ${state.edgeLocalOnline ? 'Online' : 'Offline'}</span>`
  ];
  el.providerOverviewStrip.innerHTML = chips.join('');
}

function getPoolArrayForProvider(provider) {
  if (provider === 'elevenlabs') return state.elInfo.keyPool || [];
  if (provider === 'groq') return (state.providers.groq && state.providers.groq.keyPool) || [];
  if (provider === 'hf') return (state.providers.hf && state.providers.hf.keyPool) || [];
  return state.apiHealth.keyPool || [];
}

function renderKeyPool() {
  renderProviderOverview();
  const totalReady =
    (state.apiHealth.keyPool || []).filter((k) => k.status === 'ready').length +
    (state.elInfo.keyPool || []).filter((k) => k.status === 'ready').length +
    ((state.providers.groq && state.providers.groq.keyPool) || []).filter((k) => k.status === 'ready').length +
    ((state.providers.hf && state.providers.hf.keyPool) || []).filter((k) => k.status === 'ready').length;
  if (el.keyPoolCount) {
    el.keyPoolCount.textContent = String(totalReady);
  }
  if (el.autoFailoverToggle) {
    el.autoFailoverToggle.checked = Boolean(state.autoFailover);
  }

  const activeProvider = state.keyPoolActiveProvider || 'gemini';
  const labelMap = { gemini: 'Gemini TTS', elevenlabs: 'ElevenLabs', groq: 'Groq', hf: 'Hugging Face' };
  if (el.addKeyProviderLabel) {
    el.addKeyProviderLabel.textContent = labelMap[activeProvider] || activeProvider;
  }
  if (el.keyPoolProviderTabs) {
    for (const tab of el.keyPoolProviderTabs.querySelectorAll('[data-kp-provider]')) {
      tab.classList.toggle('active', tab.dataset.kpProvider === activeProvider);
    }
  }

  const pool = getPoolArrayForProvider(activeProvider);
  if (el.keyPoolList) {
    el.keyPoolList.innerHTML = '';
    if (pool.length === 0) {
      el.keyPoolList.innerHTML = `<p class="empty-history">No ${escapeHtml(labelMap[activeProvider])} keys detected. Paste one below.</p>`;
    } else {
      for (const k of pool) {
        const row = document.createElement('div');
        row.className = 'keypool-row';
        const statusCls =
          k.status === 'ready'
            ? 'badge-ready'
            : k.status === 'exhausted'
            ? 'badge-offline'
            : k.status === 'invalid'
            ? 'badge-offline'
            : 'badge-bridge';
        const statusLabel =
          k.status === 'exhausted'
            ? 'Exhausted'
            : k.status === 'invalid'
            ? 'Invalid'
            : k.cooldownRemainingSec > 0
            ? `Cooldown ${k.cooldownRemainingSec}s`
            : 'Ready';
        const quotaText =
          k.quota && Number.isFinite(k.quota.remaining)
            ? ` · ${k.quota.remaining.toLocaleString()} credits left`
            : '';
        row.innerHTML = `
          <div class="keypool-meta">
            <strong>${escapeHtml(k.id)}</strong>
            <code>${escapeHtml(k.masked)}</code>
            <span class="badge ${statusCls}">${escapeHtml(statusLabel)}</span>
            <span class="badge badge-phase2">${escapeHtml(k.source)}</span>
          </div>
          <div class="keypool-stats">req: ${k.requests || 0} · fail: ${k.failures || 0}${quotaText}</div>
        `;
        el.keyPoolList.appendChild(row);
      }
    }
  }

  const localKeys = state.extraKeysByProvider[activeProvider] || [];
  if (el.extraKeysList) {
    el.extraKeysList.innerHTML = '';
    for (let i = 0; i < localKeys.length; i++) {
      const masked = maskLocalKey(localKeys[i]);
      const row = document.createElement('div');
      row.className = 'keypool-row';
      row.innerHTML = `
        <div class="keypool-meta">
          <span>Browser key #${i + 1}</span>
          <code>${escapeHtml(masked)}</code>
        </div>
        <button type="button" class="btn-link" data-remove-key="${i}">Remove</button>
      `;
      row.querySelector('[data-remove-key]').addEventListener('click', () => {
        localKeys.splice(i, 1);
        state.extraKeysByProvider[activeProvider] = localKeys;
        state.extraKeys = state.extraKeysByProvider.gemini;
        saveJson(EXTRA_KEYS_MAP_KEY, state.extraKeysByProvider);
        saveJson(EXTRA_KEYS_KEY, state.extraKeys);
        renderKeyPool();
        runHealthCheck();
        if (activeProvider === 'elevenlabs') refreshElevenLabsInfo();
      });
      el.extraKeysList.appendChild(row);
    }
  }
}

function renderDirectorPanel() {
  if (!el.directorPanel) return;
  const list = state.directedChunks;
  el.directorPanel.classList.toggle('hidden', !Array.isArray(list) || list.length === 0);
  if (!Array.isArray(list) || list.length === 0) return;

  const doneCount = list.filter((c) => c.blob).length;
  const failedCount = list.filter((c) => c.status === 'failed').length;
  el.directorMeta.textContent =
    doneCount > 0
      ? `${doneCount}/${list.length} ready${failedCount ? ` · ${failedCount} failed` : ''}`
      : `${list.length} scene${list.length === 1 ? '' : 's'}`;

  if (el.retryFailedBtn) {
    el.retryFailedBtn.classList.toggle('hidden', failedCount === 0);
  }
  if (el.resetAudioCacheBtn) {
    el.resetAudioCacheBtn.classList.toggle('hidden', doneCount === 0);
  }
  if (el.joinCompletedBtn) {
    el.joinCompletedBtn.classList.toggle('hidden', doneCount === 0);
  }
  if (el.voiceLockBadge) {
    el.voiceLockBadge.textContent = formatVoiceLockLabel(getCurrentVoiceFingerprint());
  }
  if (el.singleKeyNote) {
    const keyCount = Array.isArray(state.apiHealth.keyPool) ? state.apiHealth.keyPool.length : 0;
    el.singleKeyNote.classList.toggle('hidden', !(keyCount <= 1 && list.length > 6));
  }

  el.directorList.innerHTML = '';
  list.forEach((chunk, idx) => {
    const item = document.createElement('div');
    item.className = 'director-item';
    const stateBadge = chunk.blob
      ? `<span class="badge badge-ready">✓ Audio${chunk.modelUsed ? ' · ' + escapeHtml(chunk.modelUsed.replace(/^gemini-/, '')) : ''}</span>`
      : chunk.status === 'failed'
      ? `<span class="badge badge-offline">Failed</span>`
      : '';
    item.innerHTML = `
      <div class="director-item-top">
        <div>
          <strong>#${idx + 1}</strong>
          ${chunk.sectionTitle ? `<span>${escapeHtml(chunk.sectionTitle)}</span>` : ''}
          <span class="badge badge-ready">${escapeHtml(chunk.emotion)}</span>
          ${stateBadge}
        </div>
        <span class="keypool-stats">${escapeHtml(chunk.tonePrompt)} · pause ${chunk.pauseAfterMs}ms</span>
      </div>
      <div class="director-text">${escapeHtml(chunk.text)}</div>
    `;
    el.directorList.appendChild(item);
  });
}

async function runHealthCheck({ testAll = false } = {}) {
  state.apiHealth.statusCode = null;
  renderHealthUI();

  try {
    const data = await geminiProxy.checkHealth({
      extraKeys: state.extraKeysByProvider,
      testAll
    });
    state.apiHealth = {
      ok: Boolean(data.ok),
      configured: Boolean(data.configured),
      keyFormat: data.keyFormat || 'none',
      statusCode: data.statusCode ?? 200,
      activeTtsModel: data.activeTtsModel || 'gemini-2.5-flash-preview-tts',
      availableTtsModels: Array.isArray(data.availableTtsModels) ? data.availableTtsModels : [],
      keyPool: Array.isArray(data.keyPool) ? data.keyPool : [],
      message: data.message || ''
    };
    if (data.providers) {
      state.providers = data.providers;
    }
  } catch (err) {
    state.apiHealth = {
      ok: false,
      configured: false,
      keyFormat: 'none',
      statusCode: 0,
      activeTtsModel: 'gemini-2.5-flash-preview-tts',
      availableTtsModels: [],
      keyPool: [],
      message:
        'Could not reach /api/health. Run locally with "npm run local" or "npx vercel dev".'
    };
  }

  renderHealthUI();
  renderKeyPool();
  renderDirectorPanel();
  renderGeminiModelOptions();
  updateStyleModeHint();
  updateAudioTagsBarVisibility();
  renderModels();
}

function setGenerating(busy, label = 'Generate Speech') {
  state.isGenerating = busy;
  el.generateBtn.disabled = busy;
  el.genSpinner.classList.toggle('hidden', !busy);
  el.generateBtnLabel.textContent = label;
  el.cancelGenBtn.classList.toggle('hidden', !busy);
}

function stopAnyPlayback() {
  browserSpeech.stop();
  state.isSpeakingNative = false;
  if (!el.audioEl.paused) {
    el.audioEl.pause();
  }
  visualizer.stop();
  el.playPauseBtn.textContent = '▶';
}

function loadAudioBlob(blob, autoPlay = true) {
  stopAnyPlayback();
  if (state.currentAudioUrl && !isSessionBlobUrl(state.currentAudioUrl)) {
    URL.revokeObjectURL(state.currentAudioUrl);
  }
  const url = URL.createObjectURL(blob);
  state.currentAudioBlob = blob;
  state.currentAudioUrl = url;
  el.audioEl.src = url;
  el.audioEl.playbackRate = Number(el.playbackRateSelect.value) || 1;
  el.audioEl.volume = Number(el.volumeSlider.value);
  el.playPauseBtn.disabled = false;
  el.seekBar.disabled = false;
  el.downloadBtn.disabled = false;

  visualizer.connectAudioElement(el.audioEl);

  if (autoPlay) {
    el.audioEl.play().catch(() => {});
  }
  return url;
}

function isSessionBlobUrl(url) {
  for (const storedUrl of state.sessionBlobs.values()) {
    if (storedUrl === url) return true;
  }
  return false;
}

function addHistoryEntry({ text, modelName, voice, language, blobUrl }) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const entry = {
    id,
    text: text.slice(0, 140),
    modelName,
    voice,
    language,
    createdAt: new Date().toISOString()
  };

  if (blobUrl) {
    state.sessionBlobs.set(id, blobUrl);
  }

  state.history = [entry, ...state.history].slice(0, 20);
  saveJson(HISTORY_KEY, state.history);
  renderHistory();
}

function renderHistory() {
  el.historyCount.textContent = String(state.history.length);
  el.historyList.innerHTML = '';

  if (state.history.length === 0) {
    el.historyList.innerHTML = '<p class="empty-history">No generations yet.</p>';
    return;
  }

  for (const item of state.history) {
    const row = document.createElement('div');
    row.className = 'history-item';
    const hasAudio = state.sessionBlobs.has(item.id);
    const timeLabel = new Date(item.createdAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    });

    row.innerHTML = `
      <div class="history-info">
        <div class="history-text">${escapeHtml(item.text)}</div>
        <div class="history-meta">${escapeHtml(item.modelName)} · ${escapeHtml(item.voice || 'default')} · ${escapeHtml(item.language.toUpperCase())} · ${escapeHtml(timeLabel)}</div>
      </div>
      <div>
        ${hasAudio ? '<button type="button" class="btn btn-ghost btn-sm" data-play-id="' + item.id + '">Play</button>' : '<span class="field-hint">Metadata only</span>'}
      </div>
    `;

    const playBtn = row.querySelector('[data-play-id]');
    if (playBtn) {
      playBtn.addEventListener('click', () => {
        const url = state.sessionBlobs.get(item.id);
        if (!url) return;
        stopAnyPlayback();
        state.currentAudioUrl = url;
        el.audioEl.src = url;
        el.playPauseBtn.disabled = false;
        el.seekBar.disabled = false;
        visualizer.connectAudioElement(el.audioEl);
        el.audioEl.play().catch(() => {});
      });
    }

    el.historyList.appendChild(row);
  }
}

async function handleGenerate() {
  if (state.isGenerating) return;
  const text = el.scriptInput.value.trim();
  if (!text) {
    showAlert('Empty Script', 'Enter or select sample text before generating speech.');
    return;
  }

  hideAlert();
  el.convertedBox.classList.add('hidden');
  el.convertedText.textContent = '';

  const model = getSelectedModel();

  // Browser Native Speech
  if (model.engineType === 'browser-native') {
    stopAnyPlayback();
    el.downloadBtn.disabled = true;
    el.seekBar.disabled = true;
    el.playPauseBtn.disabled = false;
    state.isSpeakingNative = true;

    browserSpeech.speak({
      text,
      voiceURI: state.browserVoiceURI,
      language: state.language,
      rate: state.speed,
      pitch: state.pitch,
      onStart: () => {
        el.playPauseBtn.textContent = '■';
        visualizer.startPulse();
      },
      onEnd: () => {
        state.isSpeakingNative = false;
        el.playPauseBtn.textContent = '▶';
        visualizer.stop();
      },
      onError: (err) => {
        state.isSpeakingNative = false;
        el.playPauseBtn.textContent = '▶';
        visualizer.stop();
        showAlert('Browser Speech Error', err.message);
      }
    });

    addHistoryEntry({
      text,
      modelName: model.name,
      voice: 'device',
      language: state.language,
      blobUrl: null
    });
    return;
  }

  // ElevenLabs Cloud Proxy (/api/elevenlabs)
  if (model.engineType === 'elevenlabs-proxy') {
    const cleaned = state.sanitizeForSpeech ? sanitizeTextForSpeech(text) : text;
    const activeVoiceId = getActiveElevenLabsVoiceId();
    if (!activeVoiceId) {
      showAlert('Select a Voice', 'Choose an ElevenLabs voice from the dropdown or enter a Custom Voice ID.');
      return;
    }
    const chunks =
      Array.isArray(state.directedChunks) && state.directedChunks.length > 0
        ? state.directedChunks.map((c) => c.text)
        : chunkText(cleaned, 1000);
    const blobs = [];
    setGenerating(true, chunks.length > 1 ? `ElevenLabs 1/${chunks.length}…` : 'Generating (ElevenLabs)…');
    try {
      for (let i = 0; i < chunks.length; i++) {
        setGenerating(true, chunks.length > 1 ? `ElevenLabs ${i + 1}/${chunks.length}…` : 'Generating (ElevenLabs)…');
        const r = await elevenlabsProxy.synthesizeElevenLabs({
          text: chunks[i],
          voiceId: activeVoiceId,
          modelId: state.elModelId,
          stability: state.elStability,
          similarityBoost: state.elSimilarity,
          styleExaggeration: state.elStyle,
          useSpeakerBoost: state.elSpeakerBoost,
          speed: state.elSpeed,
          outputFormat: state.elOutputFormat,
          languageCode: state.elLanguageCode,
          applyTextNormalization: state.elNorm,
          seed: state.elSeed,
          autoFailover: state.autoFailover,
          extraKeys: state.extraKeysByProvider.elevenlabs || []
        });
        blobs.push(r.blob);
      }
      const merged = blobs.length === 1 ? blobs[0] : await stitchAudioBlobs(blobs, blobs.map(() => 240));
      const url = loadAudioBlob(merged, true);
      addHistoryEntry({
        text: cleaned,
        modelName: `ElevenLabs (${state.elModelId})`,
        voice: activeVoiceId,
        language: state.language,
        blobUrl: url
      });
      refreshElevenLabsInfo();
    } catch (err) {
      showAlert('ElevenLabs Error', `${err.message}${err.details ? ' ' + err.details : ''}`);
    } finally {
      setGenerating(false);
    }
    return;
  }

  // Groq TTS Proxy (/api/groq-tts)
  if (model.engineType === 'groq-proxy') {
    setGenerating(true, 'Generating (Groq)…');
    try {
      const r = await groqProxy.synthesizeGroqTts({
        text: state.sanitizeForSpeech ? sanitizeTextForSpeech(text) : text,
        voice: state.groqVoice
      });
      const url = loadAudioBlob(r.blob, true);
      addHistoryEntry({
        text,
        modelName: `Groq TTS (${r.activeModel})`,
        voice: r.voice,
        language: 'en',
        blobUrl: url
      });
    } catch (err) {
      showAlert('Groq TTS Notice', `${err.message}${err.details ? ' ' + err.details : ''}`);
    } finally {
      setGenerating(false);
    }
    return;
  }

  // Kokoro Browser Direct slot (WebGPU / WASM)
  if (model.engineType === 'kokoro-browser') {
    if (state.language === 'ml' && /[\u0D00-\u0D7F]/.test(text)) {
      showAlert(
        'Kokoro-82M is English-focused',
        'For natural Malayalam speech, switch to Gemini TTS, IndicF5, or edge-tts Local.'
      );
      return;
    }
    setGenerating(true, 'Loading Kokoro-82M…');
    if (el.kokoroProgressWrap) el.kokoroProgressWrap.classList.remove('hidden');
    try {
      const r = await browserKokoro.synthesize({
        text: state.sanitizeForSpeech ? sanitizeTextForSpeech(text) : text,
        voice: state.kokoroVoice,
        speed: state.speed,
        onProgress: (info) => {
          if (el.kokoroProgressBar) {
            el.kokoroProgressBar.style.width = `${info.progress || 0}%`;
          }
          if (el.kokoroStatusText) {
            el.kokoroStatusText.textContent =
              info.status === 'ready'
                ? 'Model cached in browser for instant offline reuse.'
                : `Loading ${info.file || 'model'} (${info.progress || 0}%)…`;
          }
        }
      });
      const url = loadAudioBlob(r.blob, true);
      addHistoryEntry({
        text,
        modelName: 'Kokoro-82M (Browser Direct)',
        voice: state.kokoroVoice,
        language: 'en',
        blobUrl: url
      });
    } catch (err) {
      showAlert('Kokoro-82M Browser Direct', err.message);
    } finally {
      setGenerating(false);
    }
    return;
  }

  // Online Bridge slot (HF Spaces proxy via /api/hf with custom URL fallback)
  if (model.engineType === 'online-bridge') {
    const customEndpoint = state.bridgeUrls[model.id] || el.bridgeEndpointInput.value.trim();
    const hfEngineMap = {
      'indicf5-bridge': 'indicf5',
      'f5-bridge': 'f5-tts',
      'chatterbox-bridge': 'chatterbox'
    };
    const hfEngine = hfEngineMap[model.id];
    setGenerating(true, `Calling ${model.name}…`);
    try {
      const result = customEndpoint
        ? await onlineBridge.synthesizeViaBridge({
            modelId: model.id,
            endpoint: customEndpoint,
            text,
            referenceAudioName: state.referenceAudioName
          })
        : await hfBridge.synthesizeHfBridge({
            engine: hfEngine,
            text,
            language: state.language,
            refAudioBase64: state.refAudioBase64,
            refAudioMime: state.refAudioMime,
            refText: (el.refTextInput && el.refTextInput.value.trim()) || '',
            speed: state.speed
          });
      const url = loadAudioBlob(result.blob, true);
      addHistoryEntry({
        text,
        modelName: model.name,
        voice: state.referenceAudioName || 'default',
        language: state.language,
        blobUrl: url
      });
    } catch (err) {
      const spaceHint = err.spaceUrl ? ` Space: ${err.spaceUrl}` : '';
      showAlert(`${model.name} Bridge Notice`, `${err.message}${err.details ? ' ' + err.details : ''}${spaceHint}`);
    } finally {
      setGenerating(false);
    }
    return;
  }

  // Phase 2 Laptop Direct slot (edge-tts Local is LIVE!)
  if (model.engineType === 'laptop-direct') {
    if (model.id === 'elevenlabs-tts') {
    if (state.elInfo.ok) {
      return { text: 'ElevenLabs Ready', cls: 'badge-ready' };
    }
    if (state.elInfo.configured) {
      return { text: 'Add Credits', cls: 'badge-offline' };
    }
    return { text: 'Add Key', cls: 'badge-phase2' };
  }
  if (model.id === 'groq-tts') {
    const g = state.providers && state.providers.groq;
    if (g && g.configured && Array.isArray(g.availableTtsModels) && g.availableTtsModels.length > 0) {
      return { text: 'Groq Ready', cls: 'badge-ready' };
    }
    if (g && g.configured) return { text: 'Groq (No TTS)', cls: 'badge-bridge' };
    return { text: 'No Groq Key', cls: 'badge-phase2' };
  }
  if (model.engineType === 'online-bridge') {
    const hf = state.providers && state.providers.hf;
    if (hf && hf.ready) return { text: 'HF Ready', cls: 'badge-ready' };
    return { text: model.badge, cls: 'badge-bridge' };
  }
  if (model.id === 'indic-parler-local') {
    if (!state.parlerLocalOnline) {
      showAlert('Indic Parler-TTS Offline', 'Start local backend (start-local-backend.bat) on localhost:8010.');
      return;
    }
    const endpoint = (el.localEndpointInput && el.localEndpointInput.value) || laptopDirect.DEFAULT_LOCAL_ENDPOINT;
    const prepared = state.sanitizeForSpeech ? sanitizeTextForSpeech(text) : text;
    const items =
      Array.isArray(state.directedChunks) && state.directedChunks.length > 0
        ? state.directedChunks
        : chunkText(prepared, 380).map((t) => ({ text: t, emotion: 'calm', pauseAfterMs: 260 }));
    const controller = new AbortController();
    state.abortController = controller;
    const blobs = [];
    const pauses = [];
    try {
      for (let i = 0; i < items.length; i++) {
        setGenerating(
          true,
          items.length > 1 ? `Indic Parler GPU ${i + 1}/${items.length}…` : 'Indic Parler GPU…'
        );
        const r = await laptopDirect.synthesizeIndicParler({
          text: items[i].text,
          speaker: state.parlerSpeaker,
          description: state.parlerDescription,
          style: items[i].tonePrompt || state.style,
          endpoint,
          signal: controller.signal
        });
        blobs.push(r.blob);
        pauses.push(items[i].pauseAfterMs || 260);
        if (state.directedChunks[i]) {
          state.directedChunks[i].blob = r.blob;
          state.directedChunks[i].status = 'done';
          state.directedChunks[i].modelUsed = 'indic-parler-local';
        }
      }
      const merged = await stitchAudioBlobs(blobs, pauses);
      const url = loadAudioBlob(merged, true);
      addHistoryEntry({
        text: prepared,
        modelName: `Indic Parler-TTS Local (${state.parlerSpeaker || 'Anjali'})`,
        voice: state.parlerSpeaker || 'Anjali',
        language: state.language,
        blobUrl: url
      });
      renderDirectorPanel();
      checkEdgeBackend();
    } catch (err) {
      if (err && err.name !== 'AbortError') {
        showAlert('Indic Parler-TTS Local Error', err.message);
      }
    } finally {
      state.abortController = null;
      setGenerating(false);
    }
    return;
  }

  if (model.id === 'edge-tts-local') {
      const endpoint = (el.localEndpointInput && el.localEndpointInput.value) || laptopDirect.DEFAULT_LOCAL_ENDPOINT;
      const prepared = state.sanitizeForSpeech ? sanitizeTextForSpeech(text) : text;
      const items =
        Array.isArray(state.directedChunks) && state.directedChunks.length > 0
          ? state.directedChunks
          : chunkText(prepared).map((t) => ({ text: t, emotion: 'calm', pauseAfterMs: 260 }));
      const controller = new AbortController();
      state.abortController = controller;
      const blobs = [];
      const pauses = [];
      try {
        for (let i = 0; i < items.length; i++) {
          setGenerating(true, items.length > 1 ? `edge-tts ${i + 1}/${items.length}…` : 'edge-tts…');
          const explicitStyle = (el.styleInput && el.styleInput.value.trim()) || state.style.trim();
          const prosody = explicitStyle
            ? laptopDirect.mapStyleToEdgeProsody(explicitStyle, state.speed)
            : laptopDirect.mapEmotionToEdgeProsody(items[i].emotion, state.speed);
          const r = await laptopDirect.synthesizeEdgeTts({
            text: items[i].text,
            voice: state.edgeVoiceId,
            rate: prosody.rate,
            pitch: prosody.pitch,
            endpoint,
            signal: controller.signal
          });
          blobs.push(r.blob);
          pauses.push(items[i].pauseAfterMs || 260);
          if (state.directedChunks[i]) {
            state.directedChunks[i].blob = r.blob;
            state.directedChunks[i].status = 'done';
            state.directedChunks[i].modelUsed = 'edge-tts-local';
          }
        }
        const merged = await stitchAudioBlobs(blobs, pauses);
        const url = loadAudioBlob(merged, true);
        addHistoryEntry({
          text: prepared,
          modelName: `edge-tts Local (${state.edgeVoiceId || 'default'})`,
          voice: state.edgeVoiceId || 'ml-IN',
          language: state.language,
          blobUrl: url
        });
        renderDirectorPanel();
      } catch (err) {
        if (err && err.name !== 'AbortError') {
          showAlert('edge-tts Local Error', `${err.message} — Make sure localhost:8000 is running (start-edge-backend.bat).`);
        }
      } finally {
        state.abortController = null;
        setGenerating(false);
      }
      return;
    }

    try {
      await laptopDirect.synthesizeLocal({
        modelId: model.id,
        endpoint: el.localEndpointInput.value
      });
    } catch (err) {
      showAlert('Phase 2 · Laptop Direct', err.message);
    }
    return;
  }

  // Gemini Cloud Proxy (/api/tts) with AI Director scenes, retry, adaptive split, key failover & partial safety
  const useDirector = Array.isArray(state.directedChunks) && state.directedChunks.length > 0;
  const preparedText = state.sanitizeForSpeech ? sanitizeTextForSpeech(text) : text;
  if (!useDirector && !preparedText) {
    showAlert('Empty Script', 'No readable text left after cleaning Markdown and emojis.');
    return;
  }

  const workItems = useDirector
    ? state.directedChunks.map((c) => ({
        text: c.text,
        style: c.tonePrompt || el.styleInput.value.trim(),
        pauseAfterMs: c.pauseAfterMs || 320
      }))
    : chunkText(preparedText).map((c) => ({
        text: c,
        style: el.styleInput.value.trim(),
        pauseAfterMs: 260
      }));

  const controller = new AbortController();
  state.abortController = controller;

  const wavBlobs = [];
  const pauseList = [];
  const spokenParts = [];
  const startedAt = Date.now();
  let currentLabel = `Generating chunk 1 of ${workItems.length}…`;

  const elapsedTimer = setInterval(() => {
    const secs = Math.floor((Date.now() - startedAt) / 1000);
    el.generateBtnLabel.textContent = `${currentLabel} (${secs}s)`;
  }, 1000);

  const currentFp = getCurrentVoiceFingerprint();
  if (useDirector) {
    clearMismatchedSceneBlobs(state.directedChunks, currentFp);
  }

  const requestBase = {
    language: state.language,
    autoTransliterate: state.autoTransliterate,
    autoFailover: state.autoFailover,
    allowModelFallback: false,
    voice: state.voice,
    model: state.selectedGeminiModel || '',
    extraKeys: state.extraKeys
  };

  let completedChunks = 0;
  let lastError = null;

  try {
    for (let i = 0; i < workItems.length; i++) {
      const item = workItems[i];

      // Reuse already-completed scene audio when retrying failed scenes
      if (useDirector && state.directedChunks[i] && state.directedChunks[i].blob) {
        wavBlobs.push(state.directedChunks[i].blob);
        pauseList.push(item.pauseAfterMs);
        spokenParts.push(state.directedChunks[i].spokenText || item.text);
        completedChunks += 1;
        continue;
      }

      currentLabel =
        workItems.length > 1
          ? `Generating chunk ${i + 1} of ${workItems.length}…`
          : 'Generating…';
      setGenerating(true, `${currentLabel} (${Math.floor((Date.now() - startedAt) / 1000)}s)`);

      try {
        const chunkResults = await generateChunkWithResilience(
          item.text,
          { ...requestBase, style: item.style },
          controller.signal,
          (mode, extraSec) => {
            if (mode === 'countdown') {
              currentLabel = `429 backoff chunk ${i + 1}/${workItems.length}: ${extraSec}s…`;
            } else if (mode === 'splitting') {
              currentLabel = `Splitting chunk ${i + 1}/${workItems.length}…`;
            } else {
              currentLabel = `Retrying chunk ${i + 1}/${workItems.length}…`;
            }
          }
        );

        const sceneBlobs = [];
        const scenePauses = [];
        const sceneSpoken = [];
        for (let j = 0; j < chunkResults.length; j++) {
          const r = chunkResults[j];
          wavBlobs.push(r.blob);
          sceneBlobs.push(r.blob);
          const pMs = j === chunkResults.length - 1 ? item.pauseAfterMs : 180;
          pauseList.push(pMs);
          scenePauses.push(pMs);
          spokenParts.push(r.spokenText || item.text);
          sceneSpoken.push(r.spokenText || item.text);
        }

        if (useDirector && state.directedChunks[i]) {
          const mergedSceneBlob =
            sceneBlobs.length === 1 ? sceneBlobs[0] : await stitchWavBlobs(sceneBlobs, scenePauses);
          state.directedChunks[i].blob = mergedSceneBlob;
          state.directedChunks[i].status = 'done';
          state.directedChunks[i].error = '';
          state.directedChunks[i].spokenText = sceneSpoken.join(' ');
          state.directedChunks[i].modelUsed = chunkResults[0].activeModel || '';
          state.directedChunks[i].keySlot = chunkResults[0].keySlot || '';
          state.directedChunks[i].voiceFingerprint = { ...currentFp };
          renderDirectorPanel();
        }
        completedChunks += 1;
      } catch (chunkErr) {
        if (chunkErr && chunkErr.name === 'AbortError') throw chunkErr;
        lastError = chunkErr;
        if (useDirector && state.directedChunks[i]) {
          state.directedChunks[i].status = 'failed';
          state.directedChunks[i].error = chunkErr.message || 'Failed';
          renderDirectorPanel();
          // Continue collecting remaining scenes? Stop immediately on auth/404, continue on 429/503 only via retry button
        }
        throw chunkErr;
      }

      if (i < workItems.length - 1) {
        await sleep(400, controller.signal);
      }
    }

    const finalBlob =
      wavBlobs.length === 1 ? wavBlobs[0] : await stitchWavBlobs(wavBlobs, pauseList);
    const fullSpoken = spokenParts.join('\n\n').trim();

    if (fullSpoken && fullSpoken !== text) {
      el.convertedText.textContent = fullSpoken;
      el.convertedBox.classList.remove('hidden');
    }

    const blobUrl = loadAudioBlob(finalBlob, true);
    addHistoryEntry({
      text: preparedText || text,
      modelName: `${model.name} (${state.selectedGeminiModel || state.apiHealth.activeTtsModel})`,
      voice: state.voice,
      language: state.language,
      blobUrl
    });
    runHealthCheck();
  } catch (err) {
    if (wavBlobs.length > 0) {
      try {
        const partialBlob =
          wavBlobs.length === 1 ? wavBlobs[0] : await stitchWavBlobs(wavBlobs, pauseList);
        const partialSpoken = spokenParts.join('\n\n').trim();
        if (partialSpoken && partialSpoken !== text) {
          el.convertedText.textContent = partialSpoken;
          el.convertedBox.classList.remove('hidden');
        }
        const blobUrl = loadAudioBlob(partialBlob, false);
        addHistoryEntry({
          text: `[Partial ${completedChunks}/${workItems.length}] ${preparedText || text}`,
          modelName: model.name,
          voice: state.voice,
          language: state.language,
          blobUrl
        });
      } catch (_) {
        // ignore stitching failure on partial save
      }
    }

    if (err && err.name === 'AbortError') {
      if (completedChunks > 0) {
        showAlert(
          'Generation Cancelled — Partial Audio Saved',
          `Kept ${completedChunks} of ${workItems.length} completed chunks ready to play and download.`
        );
      }
      return;
    }

    const metaParts = [];
    if (err && err.status) metaParts.push(`HTTP ${err.status}`);
    if (err && err.keySlot) metaParts.push(err.keySlot);
    if (err && err.ttsModel) metaParts.push(err.ttsModel);
    const metaSuffix = metaParts.length ? ` [${metaParts.join(' · ')}]` : '';

    let title = `TTS Generation Failed${metaSuffix}`;
    let detail = (err && err.message) || 'Unknown error.';
    if (completedChunks > 0) {
      title = `Stopped at Scene ${completedChunks + 1} of ${workItems.length}${metaSuffix}`;
      detail = `${detail} Completed ${completedChunks} scene(s) are saved — click "Retry Failed Scenes Only" or "Join Completed Audio".`;
    }
    if (err && err.details) {
      detail += ` ${err.details}`;
    }
    showAlert(title, detail);
    runHealthCheck();
  } finally {
    clearInterval(elapsedTimer);
    state.abortController = null;
    setGenerating(false);
    renderDirectorPanel();
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        const abortErr = new Error('Cancelled by user.');
        abortErr.name = 'AbortError';
        reject(abortErr);
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          const abortErr = new Error('Cancelled by user.');
          abortErr.name = 'AbortError';
          reject(abortErr);
        },
        { once: true }
      );
    }
  });
}

function isRetryableError(err) {
  if (!err || err.name === 'AbortError') return false;
  return (
    err.status === 429 ||
    err.status === 503 ||
    err.status === 504 ||
    err.code === 'TIMEOUT' ||
    err.code === 'CLIENT_TIMEOUT'
  );
}

function isTimeoutError(err) {
  return (
    err &&
    (err.status === 504 || err.code === 'TIMEOUT' || err.code === 'CLIENT_TIMEOUT')
  );
}

async function generateChunkWithResilience(chunkTextItem, requestBase, signal, onStatus) {
  try {
    return [await geminiProxy.synthesizeChunk({ ...requestBase, text: chunkTextItem }, signal)];
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;

    if (isRetryableError(err)) {
      if (err.status === 429) {
        const waitSec = err.retryAfterSec
          ? Math.max(4, Math.min(20, err.retryAfterSec))
          : 10;
        for (let s = waitSec; s > 0; s--) {
          if (onStatus) onStatus('countdown', s);
          await sleep(1000, signal);
        }
      } else {
        if (onStatus) onStatus('retrying');
        await sleep(1200, signal);
      }

      try {
        return [await geminiProxy.synthesizeChunk({ ...requestBase, text: chunkTextItem }, signal)];
      } catch (retryErr) {
        if (retryErr && retryErr.name === 'AbortError') throw retryErr;

        // Adaptive split if chunk still times out and is long enough
        if (isTimeoutError(retryErr) && chunkTextItem.length > 200) {
          const halves = splitChunkInHalf(chunkTextItem);
          if (halves.length === 2) {
            if (onStatus) onStatus('splitting');
            const results = [];
            for (const half of halves) {
              const res = await geminiProxy.synthesizeChunk({ ...requestBase, text: half }, signal);
              results.push(res);
              await sleep(300, signal);
            }
            return results;
          }
        }
        throw retryErr;
      }
    }
    throw err;
  }
}

async function checkEdgeBackend() {
  // Skip localhost:8010 probe when hosted on HTTPS (e.g., Vercel production) to avoid noisy console errors
  if (typeof window !== 'undefined' && window.location && window.location.protocol === 'https:') {
    state.edgeLocalOnline = false;
    state.parlerLocalOnline = false;
    state.edgeVoices = [];
    if (el.localStatusText) {
      el.localStatusText.textContent = 'Laptop Direct is available only when running locally.';
    }
    if (el.parlerGpuStatus) {
      el.parlerGpuStatus.textContent = 'Laptop Local Only — run start-local-backend.bat on your PC.';
    }
    renderModels();
    return;
  }
  const endpoint =
    (el.localEndpointInput && el.localEndpointInput.value) || laptopDirect.DEFAULT_LOCAL_ENDPOINT;
  const info = await laptopDirect.checkLocalServer(endpoint);
  state.edgeLocalOnline = Boolean(info.online);
  const parlerInfo = info.engines && info.engines['indic-parler-tts'];
  state.parlerLocalOnline = Boolean(info.online && parlerInfo && parlerInfo.ready);
  state.parlerLoaded = Boolean(parlerInfo && parlerInfo.loaded);
  state.parlerGpuName = info.gpuName || '';
  state.parlerVramTotalMb = info.vramTotalMb || 0;
  state.parlerVramAllocMb = info.vramAllocatedMb || 0;
  if (parlerInfo && Array.isArray(parlerInfo.speakers) && parlerInfo.speakers.length > 0) {
    state.parlerSpeakers = parlerInfo.speakers;
  }

  if (state.edgeLocalOnline) {
    try {
      state.edgeVoices = await laptopDirect.getLocalVoices(endpoint);
      if (!state.edgeVoiceId && state.edgeVoices.length > 0) {
        const mlVoice = state.edgeVoices.find((v) => v.locale.startsWith('ml-IN'));
        state.edgeVoiceId = mlVoice ? mlVoice.id : state.edgeVoices[0].id;
      }
    } catch (_) {
      state.edgeVoices = [];
    }
    if (el.localStatusText) {
      el.localStatusText.textContent = `Connected (${state.edgeVoices.length} edge voices · GPU: ${state.parlerGpuName || 'CPU'}).`;
    }
  } else {
    state.edgeVoices = [];
    if (el.localStatusText) {
      el.localStatusText.textContent = `Offline (${endpoint}). Run start-local-backend.bat.`;
    }
  }
  if (getSelectedModel().id === 'indic-parler-local') {
    renderIndicParlerControls();
    renderVoiceOptions();
  }
  renderModels();
  if (getSelectedModel().id === 'edge-tts-local') {
    renderVoiceOptions();
  }
}

async function checkPendingRecovery() {
  const saved = await loadJob();
  if (!saved || !Array.isArray(saved.chunks) || saved.chunks.length === 0) return;
  const doneCount = saved.chunks.filter((c) => c.blob).length;
  if (doneCount >= saved.chunks.length) return;
  state.pendingRecoveryJob = saved;
  if (el.recoverBanner && el.recoverText) {
    el.recoverText.textContent = `Found ${doneCount} of ${saved.chunks.length} saved scenes from your previous Auto-Pilot run.`;
    el.recoverBanner.classList.remove('hidden');
  }
}

function waitForCooldownOrAction(waitSec, chunkIndex, totalChunks, savedCount, signal) {
  return new Promise((resolve) => {
    let remaining = Math.max(1, Math.min(90, Math.round(waitSec || 35)));
    let settled = false;

    const finish = (action) => {
      if (settled) return;
      settled = true;
      clearInterval(interval);
      state.waitActionResolver = null;
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(action);
    };

    const onAbort = () => finish('pause');
    if (signal) {
      if (signal.aborted) return finish('pause');
      signal.addEventListener('abort', onAbort, { once: true });
    }

    state.waitActionResolver = finish;

    const updateBanner = () => {
      showAlert(
        'Auto-Waiting for Quota Reset',
        `Waiting for quota reset — auto-resuming chunk ${chunkIndex + 1} of ${totalChunks} in ${remaining}s… (${savedCount} chunks saved)`,
        {
          waiting: true,
          showEdge: state.edgeLocalOnline,
          showPause: savedCount > 0
        }
      );
      if (el.autoPilotBtnLabel) {
        el.autoPilotBtnLabel.textContent = `Auto-waiting ${remaining}s (${savedCount}/${totalChunks})…`;
      }
    };

    updateBanner();
    const interval = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        finish('resume');
      } else {
        updateBanner();
      }
    }, 1000);
  });
}

async function runAutoPilot({ resumeExisting = false } = {}) {
  if (state.isGenerating) return;
  hideAlert();

  const rawText = el.scriptInput.value.trim();
  if (!resumeExisting && !rawText) {
    showAlert('Empty Script', 'Paste your script first, then click Auto-Pilot.');
    return;
  }

  const controller = new AbortController();
  state.abortController = controller;
  state.isGenerating = true;
  if (el.autoPilotBtn) el.autoPilotBtn.disabled = true;
  if (el.generateBtn) el.generateBtn.disabled = true;
  if (el.autoPilotSpinner) el.autoPilotSpinner.classList.remove('hidden');
  if (el.cancelGenBtn) el.cancelGenBtn.classList.remove('hidden');

  try {
    // 1. Clean & prepare scene plan (or reuse existing on recovery)
    let scenes = resumeExisting && Array.isArray(state.directedChunks) && state.directedChunks.length > 0
      ? state.directedChunks
      : [];

    if (scenes.length === 0) {
      const cleaned = sanitizeTextForSpeech(rawText);
      if (el.autoPilotBtnLabel) el.autoPilotBtnLabel.textContent = 'Directing scenes…';
      try {
        const res = await geminiProxy.analyzeScript(
          {
            text: cleaned,
            language: state.language,
            autoTransliterate: state.autoTransliterate,
            expandPhonetics: true,
            brain: state.directorBrain || 'auto'
          },
          { extraKeys: state.extraKeys, signal: controller.signal }
        );
        scenes = Array.isArray(res.chunks) ? res.chunks : [];
      } catch (_) {
        // Safe deterministic fallback: NEVER abort Auto-Pilot if /api/analyze hits 429
        scenes = chunkText(cleaned, state.language === 'ml' ? 360 : 750).map((t) => ({
          text: t,
          emotion: 'calm',
          tonePrompt: 'natural expressive narration',
          pauseAfterMs: 300,
          sectionTitle: ''
        }));
      }
      state.directedChunks = scenes;
      renderDirectorPanel();
    }

    const currentFp = getCurrentVoiceFingerprint();
    const clearedCount = clearMismatchedSceneBlobs(scenes, currentFp);
    if (clearedCount > 0) {
      renderDirectorPanel();
    }

    await saveJob({
      scriptText: rawText,
      language: state.language,
      voiceFingerprint: currentFp,
      chunks: scenes
    });

    // 2. Execute persistent sequential queue (strict single voice/engine/model lock!)
    let forceEdgeForRest = getSelectedModel().id === 'edge-tts-local';

    for (let i = 0; i < scenes.length; i++) {
      if (scenes[i].blob && fingerprintMatches(scenes[i].voiceFingerprint, currentFp)) {
        continue; // already saved in IndexedDB / memory with matching voice fingerprint
      }

      let attempts = 0;
      let waitCycles = 0;
      const maxTransientAttempts = 3;
      const maxWaitCycles = 20;

      while (!scenes[i].blob) {
        const doneCount = scenes.filter((c) => c.blob).length;
        if (el.autoPilotBtnLabel) {
          el.autoPilotBtnLabel.textContent = `Auto-Pilot ${i + 1}/${scenes.length}… (${doneCount} saved)`;
        }

        // Direct Indic Parler-TTS Local GPU path
        if (getSelectedModel().id === 'indic-parler-local') {
          if (!state.parlerLocalOnline) {
            throw new Error('Indic Parler-TTS Local backend is offline. Run start-local-backend.bat.');
          }
          const parlerRes = await laptopDirect.synthesizeIndicParler({
            text: scenes[i].text,
            speaker: state.parlerSpeaker,
            description: state.parlerDescription,
            style: scenes[i].tonePrompt || state.style,
            signal: controller.signal
          });
          scenes[i].blob = parlerRes.blob;
          scenes[i].status = 'done';
          scenes[i].modelUsed = 'indic-parler-local';
          scenes[i].voiceFingerprint = {
            engine: 'indic-parler-local',
            model: 'indic-parler-tts',
            voice: state.parlerSpeaker || 'Anjali'
          };
          renderDirectorPanel();
          await saveJob({ scriptText: rawText, language: state.language, voiceFingerprint: scenes[i].voiceFingerprint, chunks: scenes });
          break;
        }

        // Direct edge-tts Local path
        if (forceEdgeForRest && state.edgeLocalOnline) {
          const prosody = laptopDirect.mapEmotionToEdgeProsody(scenes[i].emotion, state.speed);
          const edgeRes = await laptopDirect.synthesizeEdgeTts({
            text: scenes[i].text,
            voice: state.edgeVoiceId,
            rate: prosody.rate,
            pitch: prosody.pitch,
            signal: controller.signal
          });
          scenes[i].blob = edgeRes.blob;
          scenes[i].status = 'done';
          scenes[i].modelUsed = 'edge-tts-local';
          scenes[i].voiceFingerprint = { engine: 'edge-tts-local', model: 'edge-tts', voice: state.edgeVoiceId || 'default' };
          renderDirectorPanel();
          await saveJob({ scriptText: rawText, language: state.language, voiceFingerprint: scenes[i].voiceFingerprint, chunks: scenes });
          break;
        }

        // Direct ElevenLabs Auto-Pilot path (strictly locked voice & model!)
        if (getSelectedModel().engineType === 'elevenlabs-proxy') {
          try {
            const elRes = await elevenlabsProxy.synthesizeElevenLabs(
              {
                text: scenes[i].text,
                voiceId: state.elVoiceId,
                modelId: state.elModelId,
                stability: state.elStability,
                speed: state.speed,
                autoFailover: state.autoFailover,
                extraKeys: state.extraKeysByProvider.elevenlabs || []
              },
              controller.signal
            );
            scenes[i].blob = elRes.blob;
            scenes[i].status = 'done';
            scenes[i].modelUsed = elRes.activeModel || state.elModelId;
            scenes[i].keySlot = elRes.keySlot || '';
            scenes[i].voiceFingerprint = { engine: 'elevenlabs-proxy', model: state.elModelId, voice: state.elVoiceId };
            renderDirectorPanel();
            await saveJob({ scriptText: rawText, language: state.language, voiceFingerprint: scenes[i].voiceFingerprint, chunks: scenes });
            refreshElevenLabsInfo();
            break;
          } catch (err) {
            if (err && err.name === 'AbortError') throw err;
            if (err.status === 429 || err.status === 503) {
              const savedCount = scenes.filter((c) => c.blob).length;
              const action = await waitForCooldownOrAction(err.retryAfterSec || 35, i, scenes.length, savedCount, controller.signal);
              if (action === 'pause') throw Object.assign(new Error('Paused by user'), { name: 'AbortError' });
              continue;
            }
            throw err;
          }
        }

        // Strict Gemini TTS path: concise verified style prefix, locked voiceName & locked model!
        const activeStyle =
          (el.styleInput && el.styleInput.value.trim()) ||
          state.style.trim() ||
          scenes[i].tonePrompt ||
          '';
        try {
          const r = await geminiProxy.synthesizeChunk(
            {
              text: scenes[i].text,
              language: state.language,
              autoTransliterate: state.autoTransliterate,
              autoFailover: state.autoFailover,
              allowModelFallback: false,
              voice: currentFp.voice,
              style: activeStyle,
              model: currentFp.model,
              extraKeys: state.extraKeys
            },
            controller.signal
          );
          scenes[i].blob = r.blob;
          scenes[i].status = 'done';
          scenes[i].spokenText = r.spokenText || scenes[i].text;
          scenes[i].modelUsed = r.activeModel || currentFp.model;
          scenes[i].keySlot = r.keySlot || '';
          scenes[i].voiceFingerprint = { ...currentFp };
          hideAlert();
          renderDirectorPanel();
          await saveJob({ scriptText: rawText, language: state.language, voiceFingerprint: currentFp, chunks: scenes });
          if (i < scenes.length - 1) {
            await sleep(state.fallbackToEdgeOn429 ? 500 : 1500, controller.signal);
          }
          break;
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;

          if (err.status === 429 || err.status === 503) {
            // Instant automatic fallback to edge-tts Local ONLY if user enabled it
            if (state.edgeLocalOnline && state.fallbackToEdgeOn429) {
              const prosody = laptopDirect.mapEmotionToEdgeProsody(scenes[i].emotion, state.speed);
              const edgeRes = await laptopDirect.synthesizeEdgeTts({
                text: scenes[i].text,
                voice: state.edgeVoiceId,
                rate: prosody.rate,
                pitch: prosody.pitch,
                signal: controller.signal
              });
              scenes[i].blob = edgeRes.blob;
              scenes[i].status = 'done';
              scenes[i].modelUsed = 'edge-tts-local';
              renderDirectorPanel();
              await saveJob({ scriptText: rawText, language: state.language, chunks: scenes });
              break;
            }

            waitCycles += 1;
            if (waitCycles > maxWaitCycles) {
              // Keep auto-waiting cleanly on temporary 429 cooldowns until user pauses
              waitCycles = 0;
            }

            const savedCount = scenes.filter((c) => c.blob).length;
            const action = await waitForCooldownOrAction(
              err.retryAfterSec || 35,
              i,
              scenes.length,
              savedCount,
              controller.signal
            );
            if (action === 'use-edge' && state.edgeLocalOnline) {
              forceEdgeForRest = true;
              continue;
            }
            if (action === 'pause') {
              throw Object.assign(new Error('Paused by user'), { name: 'AbortError' });
            }
            continue;
          }

          // Transient error or NO_AUDIO_DATA: retry 3 times (3s -> 7s -> 12s), then split if > 160 chars
          attempts += 1;
          const isTransient =
            err.code === 'NO_AUDIO_DATA' ||
            [500, 502, 503, 504].includes(err.status) ||
            err.code === 'TIMEOUT' ||
            err.code === 'CLIENT_TIMEOUT' ||
            err.code === 'NETWORK_ERROR';

          if (isTransient && attempts < maxTransientAttempts) {
            const backoffSec = attempts === 1 ? 3 : attempts === 2 ? 7 : 12;
            if (el.autoPilotBtnLabel) {
              el.autoPilotBtnLabel.textContent = `Retrying scene ${i + 1} in ${backoffSec}s…`;
            }
            await sleep(backoffSec * 1000, controller.signal);
            continue;
          }

          if (isTransient && scenes[i].text.length > 160) {
            const halves = splitChunkInHalf(scenes[i].text);
            if (halves.length === 2) {
              const halfBlobs = [];
              for (const half of halves) {
                const hr = await geminiProxy.synthesizeChunk(
                  {
                    text: half,
                    language: state.language,
                    autoTransliterate: state.autoTransliterate,
                    autoFailover: state.autoFailover,
                    voice: state.voice,
                    style: '',
                    model: state.selectedGeminiModel || '',
                    extraKeys: state.extraKeys
                  },
                  controller.signal
                );
                halfBlobs.push(hr.blob);
                await sleep(1000, controller.signal);
              }
              scenes[i].blob = await stitchAudioBlobs(halfBlobs, [180]);
              scenes[i].status = 'done';
              scenes[i].modelUsed = 'split-merged';
              renderDirectorPanel();
              await saveJob({ scriptText: rawText, language: state.language, chunks: scenes });
              break;
            }
          }

          scenes[i].status = 'failed';
          scenes[i].error = err.message || 'Failed';
          renderDirectorPanel();
          throw err;
        }
      }
    }

    // 3. Stitch all completed WAV/MP3 scenes smoothly into ONE 24kHz WAV
    const doneScenes = scenes.filter((c) => c.blob);
    if (doneScenes.length > 0) {
      if (el.autoPilotBtnLabel) el.autoPilotBtnLabel.textContent = 'Stitching smooth WAV…';
      const stitched = await stitchAudioBlobs(
        doneScenes.map((c) => c.blob),
        doneScenes.map((c) => c.pauseAfterMs || 260)
      );
      const url = loadAudioBlob(stitched, true);
      addHistoryEntry({
        text: rawText || 'Auto-Pilot narration',
        modelName: `Auto-Pilot (${doneScenes.length} scenes)`,
        voice: forceEdgeForRest ? (state.edgeVoiceId || 'edge-tts') : state.voice,
        language: state.language,
        blobUrl: url
      });
      await clearJob();
      if (el.recoverBanner) el.recoverBanner.classList.add('hidden');
      hideAlert();
    }
  } catch (err) {
    const doneScenes = (state.directedChunks || []).filter((c) => c.blob);
    if (doneScenes.length > 0) {
      try {
        const partial = await stitchAudioBlobs(
          doneScenes.map((c) => c.blob),
          doneScenes.map((c) => c.pauseAfterMs || 260)
        );
        loadAudioBlob(partial, false);
      } catch (_) {
        // ignore partial stitch errors
      }
    }
    if (err && err.name !== 'AbortError') {
      showAlert(
        'Auto-Pilot Stopped — Progress Saved',
        `${err.message || 'Generation error.'} (${doneScenes.length} scene(s) saved in browser storage.)`
      );
    } else if (doneScenes.length > 0) {
      showAlert(
        'Auto-Pilot Paused — Audio Saved',
        `Kept ${doneScenes.length} completed scene(s) ready to play and download.`
      );
    }
  } finally {
    state.abortController = null;
    state.isGenerating = false;
    state.waitActionResolver = null;
    if (el.autoPilotBtn) el.autoPilotBtn.disabled = false;
    if (el.generateBtn) el.generateBtn.disabled = false;
    if (el.autoPilotSpinner) el.autoPilotSpinner.classList.add('hidden');
    if (el.autoPilotBtnLabel) el.autoPilotBtnLabel.textContent = 'Auto-Pilot (Full Script → Audio)';
    if (el.cancelGenBtn) el.cancelGenBtn.classList.add('hidden');
    renderDirectorPanel();
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function bindEvents() {
  // Filter pills
  el.filterPills.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    state.filter = btn.dataset.filter;
    for (const pill of el.filterPills.querySelectorAll('.pill')) {
      pill.classList.toggle('active', pill === btn);
    }
    renderModels();
  });

  el.sortSelect.addEventListener('change', () => {
    state.sort = el.sortSelect.value;
    renderModels();
  });

  el.quickModelSelect.addEventListener('change', () => {
    selectModel(el.quickModelSelect.value);
  });

  // Samples & editor
  document.querySelectorAll('[data-sample]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sample;
      el.scriptInput.value = SAMPLE_PROMPTS[key] || '';
      if (key === 'english') {
        state.language = 'en';
      } else {
        state.language = 'ml';
      }
      renderInspector();
      updateCounts();
    });
  });

  el.clearTextBtn.addEventListener('click', () => {
    el.scriptInput.value = '';
    el.convertedBox.classList.add('hidden');
    state.directedChunks = [];
    renderDirectorPanel();
    updateCounts();
    el.scriptInput.focus();
  });

  if (el.clearDirectorBtn) {
    el.clearDirectorBtn.addEventListener('click', async () => {
      state.directedChunks = [];
      await clearJob();
      renderDirectorPanel();
    });
  }

  if (el.reanalyzeBtn) {
    el.reanalyzeBtn.addEventListener('click', async () => {
      state.directedChunks = [];
      await clearJob();
      renderDirectorPanel();
      if (el.analyzeBtn) el.analyzeBtn.click();
    });
  }

  if (el.retryFailedBtn) {
    el.retryFailedBtn.addEventListener('click', () => {
      handleGenerate();
    });
  }

  if (el.resetAudioCacheBtn) {
    el.resetAudioCacheBtn.addEventListener('click', async () => {
      for (const s of state.directedChunks || []) {
        s.blob = null;
        s.status = 'pending';
        s.error = '';
        s.modelUsed = '';
        s.keySlot = '';
        s.voiceFingerprint = null;
      }
      await clearJob();
      renderDirectorPanel();
      hideAlert();
    });
  }

  if (el.joinCompletedBtn) {
    el.joinCompletedBtn.addEventListener('click', async () => {
      const currentFp = getCurrentVoiceFingerprint();
      const matching = state.directedChunks.filter(
        (c) => c.blob && fingerprintMatches(c.voiceFingerprint, currentFp)
      );
      if (matching.length === 0) {
        showAlert(
          'No Matching Cached Audio',
          `No cached scenes match ${formatVoiceLockLabel(currentFp)}. Click Auto-Pilot or Generate Speech to render fresh audio.`
        );
        return;
      }
      try {
        const merged = await stitchWavBlobs(
          matching.map((c) => c.blob),
          matching.map((c) => c.pauseAfterMs || 260)
        );
        loadAudioBlob(merged, true);
      } catch (err) {
        showAlert('Stitch Error', err.message || 'Could not join completed audio.');
      }
    });
  }

  if (el.analyzeBtn) {
    el.analyzeBtn.addEventListener('click', async () => {
      const text = el.scriptInput.value.trim();
      if (!text) {
        showAlert('Empty Script', 'Enter a script before running AI Director.');
        return;
      }
      if (state.isAnalyzing) return;
      state.isAnalyzing = true;
      el.analyzeBtn.disabled = true;
      const prevLabel = el.analyzeBtn.textContent;
      el.analyzeBtn.textContent = 'Directing…';
      hideAlert();

      try {
        const res = await geminiProxy.analyzeScript(
          {
            text,
            language: state.language,
            autoTransliterate: state.autoTransliterate,
            expandPhonetics: true,
            brain: state.directorBrain || 'auto'
          },
          { extraKeys: state.extraKeys }
        );
        state.directedChunks = Array.isArray(res.chunks) ? res.chunks : [];
        renderDirectorPanel();
        runHealthCheck();
      } catch (err) {
        showAlert('AI Director Error', err.message || 'Failed to analyze script.');
      } finally {
        state.isAnalyzing = false;
        el.analyzeBtn.disabled = false;
        el.analyzeBtn.textContent = prevLabel;
      }
    });
  }

  if (el.previewVoiceBtn) {
    el.previewVoiceBtn.addEventListener('click', async () => {
      const model = getSelectedModel();
      const sampleText =
        state.language === 'ml'
          ? 'നമസ്കാരം, ഇതാണ് ഈ ശബ്ദത്തിന്റെ ഒരു ചെറിയ പ്രിവ്യൂ.'
          : 'Hello, this is a quick preview of the selected voice.';

      // Browser Native Speech
      if (model.engineType === 'browser-native') {
        browserSpeech.speak({
          text: sampleText,
          voiceURI: state.browserVoiceURI,
          language: state.language,
          rate: state.speed,
          pitch: state.pitch
        });
        return;
      }

      // ElevenLabs: 0-CREDIT dedicated preview player via /api/elevenlabs?action=preview (no CORS/MIME silence!)
      if (model.engineType === 'elevenlabs-proxy') {
        if (state.activePreviewAudio) {
          state.activePreviewAudio.pause();
          state.activePreviewAudio = null;
          el.previewVoiceBtn.textContent = '▶ Preview';
          return;
        }
        const activeVoiceId = getActiveElevenLabsVoiceId();
        if (!activeVoiceId) {
          showAlert('Select a Voice', 'Wait for ElevenLabs voices to load or enter a Custom Voice ID.');
          return;
        }
        const vObj = (state.elInfo.voices || []).find((v) => v.voiceId === activeVoiceId);
        if (vObj && vObj.previewUrl) {
          stopAnyPlayback();
          const proxyUrl = `/api/elevenlabs?action=preview&voiceId=${encodeURIComponent(activeVoiceId)}`;
          const previewAudio = new Audio(proxyUrl);
          state.activePreviewAudio = previewAudio;
          el.previewVoiceBtn.textContent = '■ Stop';
          const cleanup = () => {
            if (state.activePreviewAudio === previewAudio) {
              state.activePreviewAudio = null;
            }
            el.previewVoiceBtn.textContent = '▶ Preview';
          };
          previewAudio.addEventListener('ended', cleanup, { once: true });
          previewAudio.addEventListener('error', () => {
            cleanup();
            showAlert('Preview Failed', 'Could not play voice preview audio. Check network or try another voice.');
          }, { once: true });
          try {
            await previewAudio.play();
          } catch (playErr) {
            cleanup();
            showAlert('Preview Blocked', playErr && playErr.message ? playErr.message : 'Browser blocked audio playback.');
          }
          return;
        }
        // Fallback tiny 2-word live sample if custom Voice ID has no previewUrl
        const prevText = el.previewVoiceBtn.textContent;
        el.previewVoiceBtn.textContent = '…';
        el.previewVoiceBtn.disabled = true;
        try {
          const r = await elevenlabsProxy.synthesizeElevenLabs({
            text: state.language === 'ml' ? 'നമസ്കാരം!' : 'Hello there!',
            voiceId: activeVoiceId,
            modelId: state.elModelId,
            stability: state.elStability,
            similarityBoost: state.elSimilarity,
            extraKeys: state.extraKeysByProvider.elevenlabs || []
          });
          loadAudioBlob(r.blob, true);
          refreshElevenLabsInfo();
        } catch (err) {
          showAlert('Preview Failed', err.message);
        } finally {
          el.previewVoiceBtn.textContent = prevText;
          el.previewVoiceBtn.disabled = false;
        }
        return;
      }

      // Indic Parler-TTS Local GPU
      if (model.id === 'indic-parler-local') {
        if (!state.parlerLocalOnline) {
          showAlert('Indic Parler-TTS Offline', 'Start local backend (start-local-backend.bat) to preview.');
          return;
        }
        const prevText = el.previewVoiceBtn.textContent;
        el.previewVoiceBtn.textContent = '…';
        el.previewVoiceBtn.disabled = true;
        try {
          const r = await laptopDirect.synthesizeIndicParler({
            text: sampleText,
            speaker: state.parlerSpeaker,
            description: state.parlerDescription,
            style: state.style
          });
          loadAudioBlob(r.blob, true);
          checkEdgeBackend();
        } catch (err) {
          showAlert('Preview Failed', err.message);
        } finally {
          el.previewVoiceBtn.textContent = prevText;
          el.previewVoiceBtn.disabled = false;
        }
        return;
      }

      // edge-tts Local
      if (model.id === 'edge-tts-local') {
        if (!state.edgeLocalOnline) {
          showAlert('edge-tts Offline', 'Start local backend (start-edge-backend.bat) to preview.');
          return;
        }
        const prevText = el.previewVoiceBtn.textContent;
        el.previewVoiceBtn.textContent = '…';
        el.previewVoiceBtn.disabled = true;
        try {
          const r = await laptopDirect.synthesizeEdgeTts({
            text: sampleText,
            voice: state.edgeVoiceId,
            rate: '+0%',
            pitch: '+0Hz'
          });
          loadAudioBlob(r.blob, true);
        } catch (err) {
          showAlert('Preview Failed', err.message);
        } finally {
          el.previewVoiceBtn.textContent = prevText;
          el.previewVoiceBtn.disabled = false;
        }
        return;
      }

      // Groq TTS
      if (model.engineType === 'groq-proxy') {
        const prevText = el.previewVoiceBtn.textContent;
        el.previewVoiceBtn.textContent = '…';
        el.previewVoiceBtn.disabled = true;
        try {
          const r = await groqProxy.synthesizeGroqTts({
            text: 'Hello, this is a quick preview of Groq Orpheus.',
            voice: state.groqVoice
          });
          loadAudioBlob(r.blob, true);
        } catch (err) {
          showAlert('Groq Preview Notice', `${err.message}${err.details ? ' ' + err.details : ''}`);
        } finally {
          el.previewVoiceBtn.textContent = prevText;
          el.previewVoiceBtn.disabled = false;
        }
        return;
      }

      // Kokoro-82M Browser Direct
      if (model.engineType === 'kokoro-browser') {
        const prevText = el.previewVoiceBtn.textContent;
        el.previewVoiceBtn.textContent = '…';
        el.previewVoiceBtn.disabled = true;
        try {
          const r = await browserKokoro.synthesize({
            text: 'Hello, this is a preview of Kokoro running in your browser.',
            voice: state.kokoroVoice,
            speed: state.speed
          });
          loadAudioBlob(r.blob, true);
        } catch (err) {
          showAlert('Kokoro Preview Failed', err.message);
        } finally {
          el.previewVoiceBtn.textContent = prevText;
          el.previewVoiceBtn.disabled = false;
        }
        return;
      }

      if (model.engineType !== 'gemini-proxy') {
        showAlert('Preview Unavailable', 'Select ElevenLabs, Gemini TTS, Groq TTS, Kokoro-82M, edge-tts Local, or Browser Native Speech to preview.');
        return;
      }

      const activeModel = state.selectedGeminiModel || state.apiHealth.activeTtsModel;
      const previewStyle = (el.styleInput && el.styleInput.value.trim()) || state.style.trim() || '';
      const cacheKey = `${activeModel}|${state.voice}|${state.language}|${previewStyle}`;
      if (state.previewCache.has(cacheKey)) {
        loadAudioBlob(state.previewCache.get(cacheKey), true);
        return;
      }

      const prevText = el.previewVoiceBtn.textContent;
      el.previewVoiceBtn.textContent = '…';
      el.previewVoiceBtn.disabled = true;
      try {
        const res = await geminiProxy.synthesizeChunk({
          text: sampleText,
          language: state.language,
          autoTransliterate: false,
          autoFailover: state.autoFailover,
          allowModelFallback: false,
          voice: state.voice,
          style: previewStyle,
          model: state.selectedGeminiModel || '',
          extraKeys: state.extraKeys
        });
        state.previewCache.set(cacheKey, res.blob);
        state.sessionChars += sampleText.length;
        state.sessionCalls += 1;
        loadAudioBlob(res.blob, true);
        updateEstimatorAndLock();
      } catch (err) {
        showAlert('Voice Preview Failed', err.message || 'Could not generate preview.');
      } finally {
        el.previewVoiceBtn.textContent = prevText;
        el.previewVoiceBtn.disabled = false;
      }
    });
  }

  el.scriptInput.addEventListener('input', updateCounts);

  el.generateBtn.addEventListener('click', handleGenerate);
  el.cancelGenBtn.addEventListener('click', () => {
    if (state.abortController) {
      state.abortController.abort();
    }
  });

  // Alert banner
  el.dismissAlertBtn.addEventListener('click', hideAlert);
  el.fallbackSpeechBtn.addEventListener('click', () => {
    selectModel('browser-native');
  });

  // Language toggle
  el.langMlBtn.addEventListener('click', () => {
    state.language = 'ml';
    savePrefs();
    renderInspector();
  });
  el.langEnBtn.addEventListener('click', () => {
    state.language = 'en';
    savePrefs();
    renderInspector();
  });
  el.autoTransliterateToggle.addEventListener('change', () => {
    state.autoTransliterate = el.autoTransliterateToggle.checked;
    savePrefs();
  });

  if (el.geminiModelSelect) {
    el.geminiModelSelect.addEventListener('change', () => {
      state.selectedGeminiModel = el.geminiModelSelect.value;
      state.previewCache.clear();
      savePrefs();
      updateStyleModeHint();
    });
  }

  if (el.sanitizeToggle) {
    el.sanitizeToggle.checked = Boolean(state.sanitizeForSpeech);
    el.sanitizeToggle.addEventListener('change', () => {
      state.sanitizeForSpeech = el.sanitizeToggle.checked;
      savePrefs();
      updateCounts();
    });
  }

  // Voice & sliders
  if (el.autoPilotBtn) {
    el.autoPilotBtn.addEventListener('click', () => runAutoPilot({ resumeExisting: false }));
  }

  if (el.resumeNowBtn) {
    el.resumeNowBtn.addEventListener('click', () => {
      if (state.waitActionResolver) state.waitActionResolver('resume');
    });
  }

  if (el.useEdgeInsteadBtn) {
    el.useEdgeInsteadBtn.addEventListener('click', () => {
      if (state.waitActionResolver) state.waitActionResolver('use-edge');
    });
  }

  if (el.pauseDownloadBtn) {
    el.pauseDownloadBtn.addEventListener('click', () => {
      if (state.waitActionResolver) state.waitActionResolver('pause');
    });
  }

  if (el.recoverSessionBtn) {
    el.recoverSessionBtn.addEventListener('click', () => {
      if (!state.pendingRecoveryJob) return;
      el.scriptInput.value = state.pendingRecoveryJob.scriptText || '';
      state.language = state.pendingRecoveryJob.language || 'ml';
      state.directedChunks = state.pendingRecoveryJob.chunks || [];
      el.recoverBanner.classList.add('hidden');
      renderInspector();
      renderDirectorPanel();
      updateCounts();
      runAutoPilot({ resumeExisting: true });
    });
  }

  if (el.discardSessionBtn) {
    el.discardSessionBtn.addEventListener('click', async () => {
      state.pendingRecoveryJob = null;
      await clearJob();
      el.recoverBanner.classList.add('hidden');
    });
  }

  if (el.edgeFallbackToggle) {
    el.edgeFallbackToggle.checked = Boolean(state.fallbackToEdgeOn429);
    el.edgeFallbackToggle.addEventListener('change', () => {
      state.fallbackToEdgeOn429 = el.edgeFallbackToggle.checked;
      saveJson(EDGE_FALLBACK_KEY, state.fallbackToEdgeOn429);
      savePrefs();
    });
  }

  if (el.directorBrainSelect) {
    el.directorBrainSelect.addEventListener('change', () => {
      state.directorBrain = el.directorBrainSelect.value;
      savePrefs();
    });
  }

  el.voiceSelect.addEventListener('change', () => {
    const model = getSelectedModel();
    if (model.engineType === 'browser-native') {
      state.browserVoiceURI = el.voiceSelect.value;
    } else if (model.id === 'elevenlabs-tts') {
      state.elVoiceId = el.voiceSelect.value;
      savePrefs();
    } else if (model.id === 'edge-tts-local') {
      state.edgeVoiceId = el.voiceSelect.value;
    } else if (model.id === 'indic-parler-local') {
      state.parlerSpeaker = el.voiceSelect.value;
      savePrefs();
    } else if (model.id === 'groq-tts') {
      state.groqVoice = el.voiceSelect.value;
    } else if (model.engineType === 'kokoro-browser') {
      state.kokoroVoice = el.voiceSelect.value;
    } else {
      state.voice = el.voiceSelect.value;
      savePrefs();
    }
  });

  el.styleInput.addEventListener('input', () => {
    state.style = el.styleInput.value;
    savePrefs();
    syncActiveStyleChip();
  });

  if (el.clearStyleBtn) {
    el.clearStyleBtn.addEventListener('click', () => {
      el.styleInput.value = '';
      state.style = '';
      savePrefs();
      syncActiveStyleChip();
    });
  }

  el.speedSlider.addEventListener('input', () => {
    state.speed = Number(el.speedSlider.value);
    el.speedValue.textContent = `${state.speed.toFixed(2)}x`;
  });

  el.pitchSlider.addEventListener('input', () => {
    state.pitch = Number(el.pitchSlider.value);
    el.pitchValue.textContent = state.pitch.toFixed(2);
  });

  // Bridge & Phase 2
  el.bridgeEndpointInput.addEventListener('input', () => {
    const model = getSelectedModel();
    state.bridgeUrls[model.id] = el.bridgeEndpointInput.value.trim();
    saveJson(BRIDGE_URLS_KEY, state.bridgeUrls);
  });

  el.refAudioInput.addEventListener('change', () => {
    const file = el.refAudioInput.files && el.refAudioInput.files[0];
    state.referenceAudioName = file ? file.name : '';
    state.refAudioBase64 = '';
    state.refAudioMime = file ? (file.type || 'audio/wav') : '';
    el.refAudioName.textContent = file
      ? `Selected: ${file.name}`
      : 'No reference clip selected.';
    if (file) {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        state.refAudioBase64 = comma >= 0 ? result.slice(comma + 1) : result;
      };
      reader.readAsDataURL(file);
    }
  });

  if (el.parlerDescriptionInput) {
    el.parlerDescriptionInput.addEventListener('input', () => {
      state.parlerDescription = el.parlerDescriptionInput.value;
      savePrefs();
    });
  }

  if (el.unloadGpuBtn) {
    el.unloadGpuBtn.addEventListener('click', async () => {
      const endpoint = (el.localEndpointInput && el.localEndpointInput.value) || laptopDirect.DEFAULT_LOCAL_ENDPOINT;
      el.unloadGpuBtn.disabled = true;
      try {
        await laptopDirect.unloadLocalGpu(endpoint);
        await checkEdgeBackend();
      } catch (err) {
        showAlert('Unload GPU Failed', err.message);
      }
    });
  }

  el.checkLocalBtn.addEventListener('click', async () => {
    el.localStatusText.textContent = 'Pinging local server…';
    await checkEdgeBackend();
  });

  // Audio player events
  el.playPauseBtn.addEventListener('click', () => {
    if (state.isSpeakingNative) {
      stopAnyPlayback();
      return;
    }
    if (!el.audioEl.src) return;
    if (el.audioEl.paused) {
      el.audioEl.play().catch(() => {});
    } else {
      el.audioEl.pause();
    }
  });

  el.audioEl.addEventListener('play', () => {
    el.playPauseBtn.textContent = '❚❚';
    visualizer.startAudio();
  });

  el.audioEl.addEventListener('pause', () => {
    el.playPauseBtn.textContent = '▶';
    visualizer.stop();
  });

  el.audioEl.addEventListener('ended', () => {
    el.playPauseBtn.textContent = '▶';
    visualizer.stop();
  });

  el.audioEl.addEventListener('loadedmetadata', () => {
    el.totalDuration.textContent = formatTime(el.audioEl.duration);
  });

  el.audioEl.addEventListener('timeupdate', () => {
    el.currentTime.textContent = formatTime(el.audioEl.currentTime);
    if (el.audioEl.duration > 0) {
      el.seekBar.value = String((el.audioEl.currentTime / el.audioEl.duration) * 100);
    }
  });

  el.seekBar.addEventListener('input', () => {
    if (el.audioEl.duration > 0) {
      el.audioEl.currentTime = (Number(el.seekBar.value) / 100) * el.audioEl.duration;
    }
  });

  el.playbackRateSelect.addEventListener('change', () => {
    el.audioEl.playbackRate = Number(el.playbackRateSelect.value) || 1;
  });

  el.volumeSlider.addEventListener('input', () => {
    el.audioEl.volume = Number(el.volumeSlider.value);
  });

  el.downloadBtn.addEventListener('click', () => {
    if (!state.currentAudioBlob && !state.currentAudioUrl) return;
    const a = document.createElement('a');
    a.href = state.currentAudioUrl;
    a.download = `voxflow-${Date.now()}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  // History
  el.toggleHistoryBtn.addEventListener('click', () => {
    const isHidden = el.historyDrawer.classList.toggle('hidden');
    el.toggleHistoryBtn.setAttribute('aria-expanded', String(!isHidden));
  });

  el.clearHistoryBtn.addEventListener('click', () => {
    state.history = [];
    for (const url of state.sessionBlobs.values()) {
      URL.revokeObjectURL(url);
    }
    state.sessionBlobs.clear();
    saveJson(HISTORY_KEY, state.history);
    renderHistory();
  });

  // Top bar & Modals
  el.healthPill.addEventListener('click', () => runHealthCheck());
  el.recheckHealthBtn.addEventListener('click', () => runHealthCheck());
  el.openArchBtn.addEventListener('click', () => el.archModal.classList.remove('hidden'));
  el.closeArchBtn.addEventListener('click', () => el.archModal.classList.add('hidden'));
  el.archModal.addEventListener('click', (e) => {
    if (e.target === el.archModal) el.archModal.classList.add('hidden');
  });

  if (el.openKeyPoolBtn) {
    el.openKeyPoolBtn.addEventListener('click', () => {
      renderKeyPool();
      el.keyPoolModal.classList.remove('hidden');
    });
  }
  if (el.closeKeyPoolBtn) {
    el.closeKeyPoolBtn.addEventListener('click', () => el.keyPoolModal.classList.add('hidden'));
  }
  if (el.keyPoolModal) {
    el.keyPoolModal.addEventListener('click', (e) => {
      if (e.target === el.keyPoolModal) el.keyPoolModal.classList.add('hidden');
    });
  }
  if (el.autoFailoverToggle) {
    el.autoFailoverToggle.addEventListener('change', () => {
      state.autoFailover = el.autoFailoverToggle.checked;
      saveJson(AUTO_FAILOVER_KEY, state.autoFailover);
    });
  }
  if (el.keyPoolProviderTabs) {
    el.keyPoolProviderTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-kp-provider]');
      if (!btn) return;
      state.keyPoolActiveProvider = btn.dataset.kpProvider;
      renderKeyPool();
    });
  }
  if (el.estAddKeyBtn) {
    el.estAddKeyBtn.addEventListener('click', () => {
      state.keyPoolActiveProvider = el.estAddKeyBtn.dataset.provider || 'elevenlabs';
      renderKeyPool();
      el.keyPoolModal.classList.remove('hidden');
    });
  }
  if (el.estSwitchHalfBtn) {
    el.estSwitchHalfBtn.addEventListener('click', () => {
      const halfModel = (state.elInfo.models || []).find((m) => Number(m.costFactor) <= 0.5);
      if (halfModel) {
        state.elModelId = halfModel.modelId;
        renderElevenLabsControls();
        updateEstimatorAndLock();
      }
    });
  }
  if (el.elModelSelect) {
    el.elModelSelect.addEventListener('change', () => {
      state.elModelId = el.elModelSelect.value;
      savePrefs();
      updateAudioTagsBarVisibility();
      updateEstimatorAndLock();
    });
  }
  if (el.elVoiceSearch) {
    el.elVoiceSearch.addEventListener('input', () => {
      state.elVoiceSearch = el.elVoiceSearch.value;
      renderVoiceOptions();
    });
  }
  if (el.elCustomVoiceId) {
    el.elCustomVoiceId.addEventListener('input', () => {
      state.elCustomVoiceId = el.elCustomVoiceId.value.trim();
      savePrefs();
    });
  }
  if (el.elStabilitySlider) {
    el.elStabilitySlider.addEventListener('input', () => {
      state.elStability = Number(el.elStabilitySlider.value);
      if (el.elStabilityValue) el.elStabilityValue.textContent = state.elStability.toFixed(2);
      savePrefs();
    });
  }
  if (el.elSimilaritySlider) {
    el.elSimilaritySlider.addEventListener('input', () => {
      state.elSimilarity = Number(el.elSimilaritySlider.value);
      if (el.elSimilarityValue) el.elSimilarityValue.textContent = state.elSimilarity.toFixed(2);
      savePrefs();
    });
  }
  if (el.elStyleSlider) {
    el.elStyleSlider.addEventListener('input', () => {
      state.elStyle = Number(el.elStyleSlider.value);
      if (el.elStyleValue) el.elStyleValue.textContent = state.elStyle.toFixed(2);
      savePrefs();
    });
  }
  if (el.elSpeedSlider) {
    el.elSpeedSlider.addEventListener('input', () => {
      state.elSpeed = Number(el.elSpeedSlider.value);
      if (el.elSpeedValue) el.elSpeedValue.textContent = `${state.elSpeed.toFixed(2)}x`;
      savePrefs();
    });
  }
  if (el.elSpeakerBoostToggle) {
    el.elSpeakerBoostToggle.addEventListener('change', () => {
      state.elSpeakerBoost = el.elSpeakerBoostToggle.checked;
      savePrefs();
    });
  }
  if (el.elFormatSelect) {
    el.elFormatSelect.addEventListener('change', () => {
      state.elOutputFormat = el.elFormatSelect.value;
      savePrefs();
    });
  }
  if (el.elLanguageSelect) {
    el.elLanguageSelect.addEventListener('change', () => {
      state.elLanguageCode = el.elLanguageSelect.value;
      savePrefs();
    });
  }
  if (el.elNormSelect) {
    el.elNormSelect.addEventListener('change', () => {
      state.elNorm = el.elNormSelect.value;
      savePrefs();
    });
  }
  if (el.elSeedInput) {
    el.elSeedInput.addEventListener('input', () => {
      state.elSeed = el.elSeedInput.value.trim();
    });
  }
  if (el.elResetDefaultsBtn) {
    el.elResetDefaultsBtn.addEventListener('click', () => {
      state.elStability = 0.5;
      state.elSimilarity = 0.75;
      state.elStyle = 0;
      state.elSpeed = 1;
      state.elSpeakerBoost = true;
      state.elOutputFormat = 'mp3_44100_128';
      state.elLanguageCode = 'auto';
      state.elNorm = 'auto';
      state.elSeed = '';
      state.elCustomVoiceId = '';
      savePrefs();
      renderElevenLabsControls();
    });
  }
  if (el.autoTagBtn) {
    el.autoTagBtn.addEventListener('click', async () => {
      const text = el.scriptInput.value.trim();
      if (!text) {
        showAlert('Empty Script', 'Enter text before clicking Auto-Tag.');
        return;
      }
      state.lastUntaggedText = el.scriptInput.value;
      const prevLabel = el.autoTagBtn.textContent;
      el.autoTagBtn.textContent = 'Tagging…';
      el.autoTagBtn.disabled = true;
      try {
        const res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'auto-tag',
            text,
            language: state.language,
            style: state.style,
            brain: state.directorBrain || 'auto'
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
        el.scriptInput.value = data.taggedText || text;
        if (el.undoTagsBtn) el.undoTagsBtn.classList.remove('hidden');
        if (el.clearTagsBtn) el.clearTagsBtn.classList.remove('hidden');
        updateCounts();
      } catch (err) {
        showAlert('Auto-Tag Error', err.message);
      } finally {
        el.autoTagBtn.textContent = prevLabel;
        el.autoTagBtn.disabled = false;
      }
    });
  }
  if (el.undoTagsBtn) {
    el.undoTagsBtn.addEventListener('click', () => {
      if (state.lastUntaggedText !== null) {
        el.scriptInput.value = state.lastUntaggedText;
        state.lastUntaggedText = null;
        el.undoTagsBtn.classList.add('hidden');
        updateCounts();
      }
    });
  }
  if (el.clearTagsBtn) {
    el.clearTagsBtn.addEventListener('click', () => {
      el.scriptInput.value = el.scriptInput.value
        .replace(/\[(?:excited|warm|curious|serious|dramatic|whispers|whisper|laughs|laugh|sighs|sigh|pause|calm|confident|playful|sad|happy|expressive|gasp|chuckles)\]\s*/gi, '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
      el.clearTagsBtn.classList.add('hidden');
      updateCounts();
    });
  }
  document.querySelectorAll('[data-insert-tag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tag = btn.dataset.insertTag + ' ';
      const ta = el.scriptInput;
      const start = ta.selectionStart || 0;
      const end = ta.selectionEnd || 0;
      ta.value = ta.value.slice(0, start) + tag + ta.value.slice(end);
      ta.focus();
      ta.selectionStart = ta.selectionEnd = start + tag.length;
      if (el.clearTagsBtn) el.clearTagsBtn.classList.remove('hidden');
      updateCounts();
    });
  });
  if (el.addExtraKeyBtn) {
    el.addExtraKeyBtn.addEventListener('click', () => {
      const provider = state.keyPoolActiveProvider || 'gemini';
      const raw = (el.extraKeyInput.value || '').trim();
      if (!raw) return;
      const incoming = raw.split(/[,;\r\n]+/).map((s) => s.trim()).filter(Boolean);
      const list = state.extraKeysByProvider[provider] || [];
      for (const k of incoming) {
        if (!list.includes(k)) list.push(k);
      }
      state.extraKeysByProvider[provider] = list;
      state.extraKeys = state.extraKeysByProvider.gemini;
      saveJson(EXTRA_KEYS_MAP_KEY, state.extraKeysByProvider);
      saveJson(EXTRA_KEYS_KEY, state.extraKeys);
      el.extraKeyInput.value = '';
      renderKeyPool();
      runHealthCheck();
      if (provider === 'elevenlabs') refreshElevenLabsInfo();
    });
  }
  if (el.testAllKeysBtn) {
    el.testAllKeysBtn.addEventListener('click', () => runHealthCheck({ testAll: true }));
  }
  if (el.resetCooldownsBtn) {
    el.resetCooldownsBtn.addEventListener('click', async () => {
      try {
        await geminiProxy.resetKeyCooldowns({ extraKeys: state.extraKeys });
        await runHealthCheck();
      } catch (err) {
        showAlert('Key Pool Error', err.message);
      }
    });
  }

  el.focusModeBtn.addEventListener('click', () => {
    const active = el.appShell.classList.toggle('focus-mode');
    el.focusModeBtn.setAttribute('aria-pressed', String(active));
    visualizer.resize();
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleGenerate();
    } else if (e.key === 'Escape' && !el.archModal.classList.contains('hidden')) {
      el.archModal.classList.add('hidden');
    } else if (
      e.key === ' ' &&
      !['TEXTAREA', 'INPUT', 'SELECT', 'BUTTON'].includes(document.activeElement.tagName)
    ) {
      if (!el.playPauseBtn.disabled) {
        e.preventDefault();
        el.playPauseBtn.click();
      }
    }
  });

  if (browserSpeech.isSupported()) {
    window.speechSynthesis.onvoiceschanged = () => {
      if (getSelectedModel().engineType === 'browser-native') {
        renderVoiceOptions();
      }
    };
  }
}

// Init
renderStylePresets();
renderModels();
renderInspector();
renderHistory();
updateCounts();
bindEvents();
runHealthCheck();
refreshElevenLabsInfo();
checkEdgeBackend();
checkPendingRecovery();
