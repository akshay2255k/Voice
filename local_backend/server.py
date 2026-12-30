import asyncio
import gc
import io
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

import edge_tts
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

HOST = "127.0.0.1"
PORT = int(os.environ.get("LOCAL_TTS_PORT") or os.environ.get("EDGE_TTS_PORT") or "8010")
MODEL_ID = "ai4bharat/indic-parler-tts"
IDLE_UNLOAD_SECONDS = 300  # 5 minutes

CURATED_EDGE_VOICES = [
    {"id": "ml-IN-MidhunNeural", "name": "Midhun (Malayalam Male)", "locale": "ml-IN", "gender": "Male"},
    {"id": "ml-IN-SobhanaNeural", "name": "Sobhana (Malayalam Female)", "locale": "ml-IN", "gender": "Female"},
    {"id": "en-IN-NeerjaNeural", "name": "Neerja (Indian English Female)", "locale": "en-IN", "gender": "Female"},
    {"id": "en-IN-PrabhatNeural", "name": "Prabhat (Indian English Male)", "locale": "en-IN", "gender": "Male"},
    {"id": "en-US-AndrewMultilingualNeural", "name": "Andrew Multilingual (US Male)", "locale": "en-US", "gender": "Male"},
    {"id": "en-US-AvaMultilingualNeural", "name": "Ava Multilingual (US Female)", "locale": "en-US", "gender": "Female"},
    {"id": "en-US-BrianMultilingualNeural", "name": "Brian Multilingual (US Male)", "locale": "en-US", "gender": "Male"},
    {"id": "en-US-EmmaMultilingualNeural", "name": "Emma Multilingual (US Female)", "locale": "en-US", "gender": "Female"},
    {"id": "en-US-AriaNeural", "name": "Aria (US Female)", "locale": "en-US", "gender": "Female"},
    {"id": "en-US-GuyNeural", "name": "Guy (US Male)", "locale": "en-US", "gender": "Male"},
    {"id": "en-GB-SoniaNeural", "name": "Sonia (UK Female)", "locale": "en-GB", "gender": "Female"},
    {"id": "en-GB-RyanNeural", "name": "Ryan (UK Male)", "locale": "en-GB", "gender": "Male"},
]

PARLER_SPEAKERS = [
    {"id": "Anjali", "name": "Anjali (Malayalam Female · Clear & Natural)", "language": "ml", "gender": "Female"},
    {"id": "Harish", "name": "Harish (Malayalam Male · Warm & Deep)", "language": "ml", "gender": "Male"},
    {"id": "Anju", "name": "Anju (Malayalam Female · Soft & Expressive)", "language": "ml", "gender": "Female"},
    {"id": "Jaya", "name": "Jaya (Indic Female · Crisp Narration)", "language": "ml", "gender": "Female"},
    {"id": "Rohit", "name": "Rohit (Indic Male · Conversational)", "language": "en", "gender": "Male"},
    {"id": "Divya", "name": "Divya (Indic Female · Studio Clear)", "language": "en", "gender": "Female"},
]


def _load_hf_token_in_memory() -> str:
    """Read HF_TOKEN from env or ../.env.local strictly in memory (never log or return)."""
    token = (os.environ.get("HF_TOKEN") or "").strip()
    if token:
        return token
    env_path = Path(__file__).resolve().parent.parent / ".env.local"
    if not env_path.exists():
        return ""
    try:
        for line in env_path.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            if k.strip() == "HF_TOKEN":
                return v.strip().strip('"').strip("'")
    except Exception:
        pass
    return ""


LOCAL_CACHE_BASE = Path.home() / ".cache" / "voxflow-models"
LOCAL_MAIN_DIR = LOCAL_CACHE_BASE / "indic-parler-tts"


def _is_parler_cached_locally() -> bool:
    if (LOCAL_MAIN_DIR / "config.json").exists() and (LOCAL_MAIN_DIR / "model.safetensors").exists():
        return True
    hub_dir = Path(os.environ.get("HF_HOME") or (Path.home() / ".cache" / "huggingface")) / "hub" / "models--ai4bharat--indic-parler-tts" / "snapshots"
    if not hub_dir.exists():
        return False
    return any((snap / "config.json").exists() for snap in hub_dir.iterdir() if snap.is_dir())


def _extract_full_error_chain(exc: BaseException) -> str:
    parts = []
    seen = set()
    cur = exc
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        parts.append(str(cur))
        cur = cur.__cause__ or cur.__context__
    return " | ".join(parts)


def _strip_bracket_tags(text: str) -> str:
    # Strip inline audio/emotion tags like [excited], [warm], [pause 0.5s] so Parler never speaks them
    cleaned = re.sub(r"\[[^\]]{1,40}\]", " ", text or "")
    return re.sub(r"\s+", " ", cleaned).strip()


def _get_gpu_stats():
    try:
        import torch

        cuda_ok = bool(torch.cuda.is_available())
        if not cuda_ok:
            return {
                "cudaAvailable": False,
                "gpuName": None,
                "vramTotalMb": 0,
                "vramAllocatedMb": 0,
            }
        props = torch.cuda.get_device_properties(0)
        total_mb = round(props.total_memory / (1024 * 1024))
        alloc_mb = round(torch.cuda.memory_allocated(0) / (1024 * 1024))
        return {
            "cudaAvailable": True,
            "gpuName": props.name,
            "vramTotalMb": total_mb,
            "vramAllocatedMb": alloc_mb,
        }
    except Exception:
        return {
            "cudaAvailable": False,
            "gpuName": None,
            "vramTotalMb": 0,
            "vramAllocatedMb": 0,
        }


class ParlerManager:
    def __init__(self):
        self.lock = asyncio.Lock()
        self.model = None
        self.tokenizer = None
        self.description_tokenizer = None
        self.device = "cpu"
        self.dtype_label = "float32"
        self.sampling_rate = 44100
        self.last_used = 0.0
        self.last_error: Optional[str] = None

    def is_loaded(self) -> bool:
        return self.model is not None

    def _unload_sync(self) -> bool:
        was_loaded = self.model is not None
        self.model = None
        self.tokenizer = None
        self.description_tokenizer = None
        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass
        return was_loaded

    async def unload(self) -> bool:
        async with self.lock:
            return self._unload_sync()

    def _ensure_loaded_sync(self):
        if self.model is not None:
            self.last_used = time.time()
            return

        import torch
        from parler_tts import ParlerTTSForConditionalGeneration
        from transformers import AutoTokenizer

        hf_token = _load_hf_token_in_memory()
        if hf_token:
            os.environ["HF_TOKEN"] = hf_token

        use_cuda = torch.cuda.is_available()
        self.device = "cuda:0" if use_cuda else "cpu"

        if use_cuda:
            if torch.cuda.is_bf16_supported():
                torch_dtype = torch.bfloat16
                self.dtype_label = "bfloat16"
            else:
                torch_dtype = torch.float16
                self.dtype_label = "float16"
        else:
            torch_dtype = torch.float32
            self.dtype_label = "float32"

        try:
            load_kwargs = {"torch_dtype": torch_dtype}
            tok_kwargs = {}
            if hf_token:
                load_kwargs["token"] = hf_token
                tok_kwargs["token"] = hf_token

            # 1. Offline-first load from local voxflow-models dir or Hugging Face cache (works with Wi-Fi off)
            if (LOCAL_MAIN_DIR / "config.json").exists() and (LOCAL_MAIN_DIR / "model.safetensors").exists():
                main_src = str(LOCAL_MAIN_DIR)
                model = ParlerTTSForConditionalGeneration.from_pretrained(
                    main_src, local_files_only=True, torch_dtype=torch_dtype
                ).to(self.device)
                tokenizer = AutoTokenizer.from_pretrained(main_src, local_files_only=True)
                desc_name = getattr(getattr(model.config, "text_encoder", None), "_name_or_path", None) or MODEL_ID
                local_enc_dir = LOCAL_CACHE_BASE / desc_name.replace("/", "--")
                desc_src = str(local_enc_dir) if (local_enc_dir / "tokenizer_config.json").exists() else desc_name
                description_tokenizer = AutoTokenizer.from_pretrained(desc_src, local_files_only=True)
            else:
                try:
                    model = ParlerTTSForConditionalGeneration.from_pretrained(
                        MODEL_ID, local_files_only=True, torch_dtype=torch_dtype
                    ).to(self.device)
                    tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, local_files_only=True)
                    desc_name = getattr(getattr(model.config, "text_encoder", None), "_name_or_path", None) or MODEL_ID
                    description_tokenizer = AutoTokenizer.from_pretrained(desc_name, local_files_only=True)
                except OSError:
                    # 2. Fall back to online download using HF_TOKEN only if not cached
                    model = ParlerTTSForConditionalGeneration.from_pretrained(MODEL_ID, **load_kwargs).to(self.device)
                    tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, **tok_kwargs)
                    desc_name = getattr(getattr(model.config, "text_encoder", None), "_name_or_path", None) or MODEL_ID
                    description_tokenizer = AutoTokenizer.from_pretrained(desc_name, **tok_kwargs)

            model.eval()

            self.model = model
            self.tokenizer = tokenizer
            self.description_tokenizer = description_tokenizer
            self.sampling_rate = int(getattr(model.config, "sampling_rate", 44100) or 44100)
            self.last_used = time.time()
            self.last_error = None
        except Exception as exc:
            chain = _extract_full_error_chain(exc)
            low = chain.lower()
            if "public gated repositories" in low or "fine-grained token" in low:
                friendly = (
                    "HF_TOKEN is a fine-grained token without 'Read access to contents of all public gated repos you can access'. "
                    "Enable that permission at https://huggingface.co/settings/tokens (or use a Read token) and retry."
                )
                self.last_error = friendly
                raise PermissionError(friendly) from exc
            if "403" in chain or "401" in chain or "restricted" in low or "gated" in low or "authorized list" in low:
                friendly = (
                    "Access to ai4bharat/indic-parler-tts was denied (HTTP 401/403). "
                    "Verify license access at https://huggingface.co/ai4bharat/indic-parler-tts and token permissions at https://huggingface.co/settings/tokens."
                )
                self.last_error = friendly
                raise PermissionError(friendly) from exc
            self.last_error = str(exc)
            raise

    def _split_sentences(self, text: str, max_chars: int = 220):
        cleaned = re.sub(r"\s+", " ", (text or "").strip())
        if not cleaned:
            return []
        if len(cleaned) <= max_chars:
            return [cleaned]

        raw_parts = re.split(r"(?<=[.?!।\n])\s+", cleaned)
        chunks = []
        current = ""
        for part in raw_parts:
            part = part.strip()
            if not part:
                continue
            if len(part) > max_chars:
                # Split long clauses on commas/semicolons or spaces
                subparts = re.split(r"(?<=[,;:])\s+", part)
                for sp in subparts:
                    if len(sp) <= max_chars:
                        if current and len(current) + 1 + len(sp) <= max_chars:
                            current = f"{current} {sp}"
                        else:
                            if current:
                                chunks.append(current)
                            current = sp
                    else:
                        words = sp.split(" ")
                        for w in words:
                            if current and len(current) + 1 + len(w) <= max_chars:
                                current = f"{current} {w}"
                            else:
                                if current:
                                    chunks.append(current)
                                current = w
            else:
                if current and len(current) + 1 + len(part) <= max_chars:
                    current = f"{current} {part}"
                else:
                    if current:
                        chunks.append(current)
                    current = part
        if current:
            chunks.append(current)
        return chunks

    def _synthesize_sync(self, text: str, description: str, speaker: str):
        import numpy as np
        import soundfile as sf
        import torch

        self._ensure_loaded_sync()

        # Ensure speaker name appears in description so speaker persona stays locked
        desc = (description or "").strip()
        if not desc:
            desc = f"{speaker}'s voice is clear, natural, and expressive with moderate pace and studio quality."
        elif speaker and speaker.lower() not in desc.lower():
            desc = f"{speaker}'s voice: {desc}"

        chunks = self._split_sentences(text, max_chars=220)
        if not chunks:
            raise ValueError("Text is empty after cleaning.")

        desc_inputs = self.description_tokenizer(desc, return_tensors="pt").to(self.device)
        segments = []
        silence_gap = np.zeros(int(self.sampling_rate * 0.12), dtype=np.float32)

        with torch.inference_mode():
            for idx, chunk in enumerate(chunks):
                prompt_inputs = self.tokenizer(chunk, return_tensors="pt").to(self.device)
                generation = self.model.generate(
                    input_ids=desc_inputs.input_ids,
                    attention_mask=desc_inputs.attention_mask,
                    prompt_input_ids=prompt_inputs.input_ids,
                    prompt_attention_mask=prompt_inputs.attention_mask,
                )
                audio_arr = generation.cpu().float().numpy().squeeze().astype(np.float32)
                if audio_arr.ndim > 1:
                    audio_arr = audio_arr.mean(axis=0)
                segments.append(audio_arr)
                if idx < len(chunks) - 1:
                    segments.append(silence_gap)

        full_audio = np.concatenate(segments) if len(segments) > 1 else segments[0]
        peak = float(np.max(np.abs(full_audio))) if full_audio.size else 0.0
        if peak > 0.98:
            full_audio = full_audio * (0.95 / peak)

        buf = io.BytesIO()
        sf.write(buf, full_audio, self.sampling_rate, format="WAV", subtype="PCM_16")
        self.last_used = time.time()
        duration_sec = round(float(full_audio.shape[0]) / float(self.sampling_rate), 2)
        return buf.getvalue(), duration_sec, len(chunks)

    async def synthesize(self, text: str, description: str, speaker: str):
        async with self.lock:
            return await asyncio.to_thread(self._synthesize_sync, text, description, speaker)


parler_manager = ParlerManager()


async def _idle_unload_loop():
    while True:
        await asyncio.sleep(30)
        if parler_manager.is_loaded() and (time.time() - parler_manager.last_used) > IDLE_UNLOAD_SECONDS:
            await parler_manager.unload()


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(_idle_unload_loop())
    try:
        yield
    finally:
        task.cancel()
        await parler_manager.unload()


app = FastAPI(title="VoxFlow Unified Local TTS Backend", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=[
        "X-TTS-Engine",
        "X-TTS-Voice",
        "X-Device",
        "X-Gen-Ms",
        "X-Vram-Mb",
        "X-Duration-Sec",
        "X-Chunk-Count",
    ],
)


class EdgeTtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=10000)
    voice: Optional[str] = ""
    rate: Optional[str] = "+0%"
    pitch: Optional[str] = "+0Hz"
    volume: Optional[str] = "+0%"


class IndicParlerRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=10000)
    speaker: Optional[str] = "Anjali"
    description: Optional[str] = ""
    style: Optional[str] = ""


def _pick_edge_voice(text: str, requested_voice: str) -> str:
    if requested_voice and requested_voice.strip():
        return requested_voice.strip()
    if any("\u0D00" <= ch <= "\u0D7F" for ch in text):
        return "ml-IN-MidhunNeural"
    return "en-US-AndrewMultilingualNeural"


@app.get("/health")
async def health():
    gpu = _get_gpu_stats()
    return {
        "ok": True,
        "engine": "unified-local",
        "voicesLoaded": len(CURATED_EDGE_VOICES),
        "malayalamVoices": [v["id"] for v in CURATED_EDGE_VOICES if v["locale"].startswith("ml-")],
        "cudaAvailable": gpu["cudaAvailable"],
        "gpuName": gpu["gpuName"],
        "vramTotalMb": gpu["vramTotalMb"],
        "vramAllocatedMb": gpu["vramAllocatedMb"],
        "engines": {
            "edge-tts": {
                "ready": True,
                "voiceCount": len(CURATED_EDGE_VOICES),
            },
            "indic-parler-tts": {
                "ready": True,
                "loaded": parler_manager.is_loaded(),
                "cachedLocally": _is_parler_cached_locally(),
                "modelId": MODEL_ID,
                "device": "cuda" if gpu["cudaAvailable"] else "cpu",
                "dtype": parler_manager.dtype_label if parler_manager.is_loaded() else ("bfloat16" if gpu["cudaAvailable"] else "float32"),
                "speakers": PARLER_SPEAKERS,
                "error": parler_manager.last_error,
            },
        },
    }


@app.get("/voices")
async def list_voices(engine: Optional[str] = None):
    if engine == "indic-parler":
        return {"ok": True, "engine": "indic-parler-tts", "voices": PARLER_SPEAKERS}
    return {"ok": True, "voices": CURATED_EDGE_VOICES, "parlerSpeakers": PARLER_SPEAKERS}


@app.post("/tts")
async def edge_tts_endpoint(payload: EdgeTtsRequest):
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Missing text")
    voice = _pick_edge_voice(text, payload.voice or "")
    try:
        comm = edge_tts.Communicate(
            text=text,
            voice=voice,
            rate=payload.rate or "+0%",
            pitch=payload.pitch or "+0Hz",
            volume=payload.volume or "+0%",
        )
        chunks = []
        async for chunk in comm.stream():
            if chunk.get("type") == "audio":
                chunks.append(chunk["data"])
        audio_bytes = b"".join(chunks)
        if not audio_bytes:
            raise RuntimeError("edge-tts returned empty audio stream.")
        return Response(
            content=audio_bytes,
            media_type="audio/mpeg",
            headers={
                "Cache-Control": "no-store",
                "X-TTS-Engine": "edge-tts-local",
                "X-TTS-Voice": voice,
            },
        )
    except Exception as exc:
        return JSONResponse(status_code=500, content={"error": str(exc)})


@app.post("/tts/indic-parler")
async def indic_parler_endpoint(payload: IndicParlerRequest):
    text = _strip_bracket_tags(payload.text)
    if not text:
        return JSONResponse(status_code=400, content={"error": "Missing text after stripping inline tags"})

    speaker = (payload.speaker or "Anjali").strip() or "Anjali"
    desc = (payload.description or "").strip()
    if not desc and payload.style:
        desc = f"{speaker}'s voice is clear and expressive, delivering speech in a {payload.style.strip()} style in a quiet studio."

    t0 = time.perf_counter()
    try:
        wav_bytes, duration_sec, chunk_count = await parler_manager.synthesize(text, desc, speaker)
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        gpu = _get_gpu_stats()
        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "Cache-Control": "no-store",
                "X-TTS-Engine": "indic-parler-tts",
                "X-TTS-Voice": speaker,
                "X-Device": parler_manager.device,
                "X-Gen-Ms": str(elapsed_ms),
                "X-Vram-Mb": str(gpu["vramAllocatedMb"]),
                "X-Duration-Sec": str(duration_sec),
                "X-Chunk-Count": str(chunk_count),
            },
        )
    except PermissionError as exc:
        return JSONResponse(status_code=403, content={"error": str(exc)})
    except Exception as exc:
        return JSONResponse(status_code=500, content={"error": str(exc)})


@app.post("/unload")
async def unload_gpu():
    unloaded = await parler_manager.unload()
    gpu = _get_gpu_stats()
    return {
        "ok": True,
        "unloaded": unloaded,
        "vramAllocatedMb": gpu["vramAllocatedMb"],
    }


if __name__ == "__main__":
    import uvicorn

    print(f"VoxFlow Unified Local TTS Server listening at http://{HOST}:{PORT}")
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")
