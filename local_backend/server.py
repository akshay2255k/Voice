import os
from typing import Optional

import edge_tts
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

HOST = "127.0.0.1"
PORT = int(os.environ.get("LOCAL_TTS_PORT") or os.environ.get("EDGE_TTS_PORT") or "8010")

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

app = FastAPI(title="VoxFlow edge-tts Local Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["X-TTS-Engine", "X-TTS-Voice"],
)


class EdgeTtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=10000)
    voice: Optional[str] = ""
    rate: Optional[str] = "+0%"
    pitch: Optional[str] = "+0Hz"
    volume: Optional[str] = "+0%"


def _pick_edge_voice(text: str, requested_voice: str) -> str:
    if requested_voice and requested_voice.strip():
        return requested_voice.strip()
    if any("\u0D00" <= ch <= "\u0D7F" for ch in text):
        return "ml-IN-MidhunNeural"
    return "en-US-AndrewMultilingualNeural"


@app.get("/health")
async def health():
    return {
        "ok": True,
        "engine": "edge-tts-local",
        "voicesLoaded": len(CURATED_EDGE_VOICES),
        "malayalamVoices": [v["id"] for v in CURATED_EDGE_VOICES if v["locale"].startswith("ml-")],
        "engines": {
            "edge-tts": {
                "ready": True,
                "voiceCount": len(CURATED_EDGE_VOICES),
            }
        },
    }


@app.get("/voices")
async def list_voices():
    return {"ok": True, "voices": CURATED_EDGE_VOICES}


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


if __name__ == "__main__":
    import uvicorn

    print(f"VoxFlow edge-tts Local Server listening at http://{HOST}:{PORT}")
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")
