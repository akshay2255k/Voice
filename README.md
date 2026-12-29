# VoxFlow Studio

An ElevenLabs-inspired, zero-build-step All-in-One Text-to-Speech (TTS) studio built for **Vercel** deployment. Supports **English** and **Malayalam** (including automatic **Manglish → മലയാളം** transliteration), multi-chunk long-text WAV stitching, live waveform visualization, and a pluggable engine architecture ready for Phase 2 local GPU inference.

> **Security note:** Never hardcode API keys in frontend, backend, docs, or git-tracked files. Configure secrets strictly in `.env.local` (local dev) and Vercel Environment Variables (deployment).

---

## Project Structure

```text
voxflow-studio/
├── index.html                  # Main studio app shell
├── styles.css                  # Minimal dark B&W glassmorphism UI
├── js/
│   ├── app.js                  # State, UI bindings, keyboard shortcuts, history
│   ├── models.js               # Model catalog, smart sorting, status metadata
│   ├── audio.js                # Waveform canvas, playback, chunker & WAV stitcher
│   └── engines/
│       ├── geminiProxy.js      # Calls /api/tts (zero key input by users)
│       ├── browserSpeech.js    # window.speechSynthesis wrapper (EN & ML)
│       ├── browserKokoro.js    # Lazy-loaded Kokoro-82M WebGPU/WASM adapter slot
│       ├── onlineBridge.js     # Configurable HF Spaces / Gradio bridge slot
│       └── laptopDirect.js     # Phase 2 placeholder for http://localhost:8000
├── api/
│   ├── tts.js                  # Zero-dependency Vercel Function (Gemini TTS + Manglish→ML)
│   └── health.js               # Zero-dependency Vercel Function (safe key & model check)
├── .env.example                # Env var template (no real keys)
├── .gitignore                  # Ignores .env, .env.local, .vercel, node_modules, logs
├── package.json                # Minimal CommonJS manifest (zero dependencies)
├── vercel.json                 # Headers & serverless maxDuration config
└── README.md                   # Windows local setup, testing, and Phase 2 notes
```

---

## Local Setup (Windows PowerShell)

> **Important:** Do **not** use VS Code Live Server to test `/api/tts` or `/api/health` — static servers do not execute Vercel Serverless Functions. Use `npx vercel dev`.

1. Open PowerShell in `voxflow-studio`:
   ```powershell
   cd voxflow-studio
   ```

2. Create `.env.local` from the template:
   ```powershell
   Copy-Item .env.example .env.local
   ```

3. Open `.env.local` and set your real Google AI Studio key (`AIza...`):
   ```env
   GEMINI_API_KEY=AIza...your_key_here...
   GEMINI_TTS_MODEL=gemini-2.5-flash-preview-tts
   GEMINI_TEXT_MODEL=gemini-2.5-flash
   ```

4. Run syntax checks on the serverless functions:
   ```powershell
   node --check api/tts.js
   node --check api/health.js
   ```

5. Start the local Vercel dev server:
   ```powershell
   npx vercel dev
   ```

6. Open the printed local URL (typically `http://localhost:3000`).

---

## Testing Checklist

- **API Health Pill (top bar):** Click it to call `GET /api/health` and inspect `configured`, `keyFormat` (`AIza` vs `AQ` vs `other`), `activeTtsModel`, and `availableTtsModels`.
- **Manglish → Malayalam:** Keep Language on `മലയാളം` with Auto-convert ON, click the Manglish sample chip, and press `Ctrl+Enter`. Expand `"Converted Malayalam Script"` to verify the transliterated text returned via `X-Spoken-Text-B64`.
- **Long-text Chunking:** Paste >1200 characters to see live chunk count estimation and sequential generation (`Chunk 1 of N...`) stitched into one downloadable `.wav`.
- **Fallback UX:** Switch to **Browser Native Speech** anytime for instant zero-API playback.
- **Shortcuts:** `Ctrl+Enter` / `Cmd+Enter` generates speech; `Space` (outside inputs) toggles Play/Pause.

---

## Deploying to Vercel

1. Import the `voxflow-studio` directory as a project in Vercel (or deploy via `npx vercel` after confirming locally).
2. No build command or output directory override is required (Framework Preset: **Other**).
3. Add these **Environment Variables** in **Project Settings → Environment Variables**:
   - `GEMINI_API_KEY` — your Google AI Studio key (`AIza...`)
   - `GEMINI_TTS_MODEL` — `gemini-2.5-flash-preview-tts` (optional default)
   - `GEMINI_TEXT_MODEL` — `gemini-2.5-flash` (optional default)
4. Redeploy and verify `/api/health` returns `"ok": true`.

---

## Troubleshooting API Keys

- **`keyFormat: "AQ"` with `400/401/403`:** Standard Gemini Developer API calls (`generativelanguage.googleapis.com`) typically require a Google AI Studio key starting with `AIza...` from [Google AI Studio](https://aistudio.google.com/).
- **`404` Model Not Found:** Check `availableTtsModels` in the Architecture & Status modal and update `GEMINI_TTS_MODEL`.
- **`429` Rate Limit:** Wait briefly, shorten chunks, or switch temporarily to Browser Native Speech.

---

## Phase 2: Laptop Direct (`http://localhost:8000`)

The studio includes adapter slots for running open-source models locally on your own GPU via a FastAPI service at `http://localhost:8000`:

- `Kokoro-82M Local` · `Chatterbox Local` · `F5-TTS Local` · `Coqui XTTS-v2 Local`
- `IndicF5 Local` · `Indic Parler-TTS Local` · `edge-tts Local` · `Piper TTS Offline`

Recommended local backend design: **single-model auto load/unload** (load the requested model into VRAM on demand, unload the previous model first) to keep GPU memory usage predictable.
