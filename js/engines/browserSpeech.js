export function isSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function getVoices() {
  if (!isSupported()) return [];
  const voices = window.speechSynthesis.getVoices() || [];
  return [...voices].sort((a, b) => {
    const aPref = a.lang.startsWith('ml') || a.lang.startsWith('en') ? 0 : 1;
    const bPref = b.lang.startsWith('ml') || b.lang.startsWith('en') ? 0 : 1;
    if (aPref !== bPref) return aPref - bPref;
    return a.name.localeCompare(b.name);
  });
}

export function stop() {
  if (isSupported()) {
    window.speechSynthesis.cancel();
  }
}

export function speak({ text, voiceURI, language = 'en', rate = 1, pitch = 1, onStart, onEnd, onError }) {
  if (!isSupported()) {
    const err = new Error('Web Speech API is not supported in this browser.');
    if (onError) onError(err);
    return null;
  }

  stop();
  const utterance = new SpeechSynthesisUtterance(text);
  const voices = getVoices();

  let selectedVoice = null;
  if (voiceURI) {
    selectedVoice = voices.find((v) => v.voiceURI === voiceURI) || null;
  }
  if (!selectedVoice) {
    const langPrefix = language === 'ml' ? 'ml' : 'en';
    selectedVoice = voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix)) || null;
  }
  if (selectedVoice) {
    utterance.voice = selectedVoice;
    utterance.lang = selectedVoice.lang;
  } else {
    utterance.lang = language === 'ml' ? 'ml-IN' : 'en-US';
  }

  utterance.rate = Math.min(2, Math.max(0.5, Number(rate) || 1));
  utterance.pitch = Math.min(2, Math.max(0.5, Number(pitch) || 1));

  if (onStart) utterance.onstart = onStart;
  if (onEnd) utterance.onend = onEnd;
  if (onError) utterance.onerror = (e) => onError(new Error(e.error || 'Speech synthesis error'));

  window.speechSynthesis.speak(utterance);
  return utterance;
}
