#!/usr/bin/env python3
"""
VoxFlow Studio — Local edge-tts backend server (http://localhost:8000).
Uses Python stdlib http.server + edge_tts with zero extra framework dependencies.
Returns audio/mpeg bytes directly from memory (no temp files written to disk).
"""

import asyncio
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import edge_tts

HOST = "127.0.0.1"
PORT = int(os.environ.get("EDGE_TTS_PORT", "8010"))

ALLOWED_ORIGINS = {
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
}

_VOICES_CACHE = None


async def _fetch_voices():
    global _VOICES_CACHE
    if _VOICES_CACHE is None:
        all_voices = await edge_tts.list_voices()
        filtered = []
        for v in all_voices:
            locale = v.get("Locale", "")
            short_name = v.get("ShortName", "")
            if locale.startswith("ml-IN") or locale.startswith("en-IN") or locale in ("en-US",):
                filtered.append(
                    {
                        "id": short_name,
                        "name": v.get("FriendlyName", short_name),
                        "locale": locale,
                        "gender": v.get("Gender", "Unknown"),
                    }
                )
        # Put ml-IN first, then en-IN, then en-US
        def sort_key(item):
            loc = item["locale"]
            rank = 0 if loc.startswith("ml-IN") else (1 if loc.startswith("en-IN") else 2)
            return (rank, item["id"])

        filtered.sort(key=sort_key)
        _VOICES_CACHE = filtered
    return _VOICES_CACHE


async def _synthesize_mp3(text, voice, rate="+0%", pitch="+0Hz", volume="+0%"):
    communicate = edge_tts.Communicate(
        text=text,
        voice=voice,
        rate=rate,
        pitch=pitch,
        volume=volume,
    )
    chunks = []
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio":
            data = chunk.get("data")
            if data:
                chunks.append(data)
    return b"".join(chunks)


def _normalize_rate(value):
    if value is None or value == "":
        return "+0%"
    if isinstance(value, str):
        s = value.strip()
        if s.endswith("%") and (s.startswith("+") or s.startswith("-")):
            return s
        try:
            value = float(s)
        except ValueError:
            return "+0%"
    try:
        num = float(value)
        # If passed as multiplier like 1.15 -> +15%
        if 0.5 <= num <= 2.0:
            pct = int(round((num - 1.0) * 100))
        else:
            pct = int(round(num))
        pct = max(-50, min(80, pct))
        return f"+{pct}%" if pct >= 0 else f"{pct}%"
    except Exception:
        return "+0%"


def _normalize_pitch(value):
    if value is None or value == "":
        return "+0Hz"
    if isinstance(value, str):
        s = value.strip()
        if s.lower().endswith("hz") and (s.startswith("+") or s.startswith("-")):
            return s
        try:
            value = float(s)
        except ValueError:
            return "+0Hz"
    try:
        num = int(round(float(value)))
        num = max(-50, min(50, num))
        return f"+{num}Hz" if num >= 0 else f"{num}Hz"
    except Exception:
        return "+0Hz"


def _normalize_volume(value):
    if value is None or value == "":
        return "+0%"
    if isinstance(value, str):
        s = value.strip()
        if s.endswith("%") and (s.startswith("+") or s.startswith("-")):
            return s
    return "+0%"


class EdgeTTSHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        sys.stdout.write(f"[edge-tts] {format % args}\n")
        sys.stdout.flush()

    def _set_cors(self):
        origin = self.headers.get("Origin", "")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
        else:
            self.send_header("Access-Control-Allow-Origin", "http://localhost:3000")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-store")

    def _send_json(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._set_cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._set_cors()
        self.end_headers()

    def do_GET(self):
        path = urlparse(self.path).path

        if path == "/health":
            try:
                voices = asyncio.run(_fetch_voices())
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "engine": "edge-tts",
                        "voicesLoaded": len(voices),
                        "malayalamVoices": [v["id"] for v in voices if v["locale"].startswith("ml-IN")],
                    },
                )
            except Exception as exc:
                self._send_json(
                    500,
                    {"ok": False, "engine": "edge-tts", "error": str(exc)},
                )
            return

        if path == "/voices":
            try:
                voices = asyncio.run(_fetch_voices())
                self._send_json(200, {"ok": True, "voices": voices})
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        if path != "/tts":
            self._send_json(404, {"ok": False, "error": "Not found"})
            return

        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"

        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            self._send_json(400, {"ok": False, "error": "Invalid JSON body."})
            return

        text = str(payload.get("text", "")).strip()
        if not text:
            self._send_json(400, {"ok": False, "error": "Text is required."})
            return

        try:
            voices = asyncio.run(_fetch_voices())
            default_ml = next((v["id"] for v in voices if v["locale"].startswith("ml-IN")), "ml-IN-SobhanaNeural")
            voice = str(payload.get("voice", "")).strip() or default_ml
            rate = _normalize_rate(payload.get("rate"))
            pitch = _normalize_pitch(payload.get("pitch"))
            volume = _normalize_volume(payload.get("volume"))

            audio_bytes = asyncio.run(_synthesize_mp3(text, voice, rate, pitch, volume))
            if not audio_bytes:
                self._send_json(502, {"ok": False, "error": "edge-tts returned empty audio."})
                return

            self.send_response(200)
            self._set_cors()
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Content-Length", str(len(audio_bytes)))
            self.send_header("X-TTS-Engine", "edge-tts")
            self.send_header("X-TTS-Voice", voice)
            self.end_headers()
            self.wfile.write(audio_bytes)
        except Exception as exc:
            self._send_json(500, {"ok": False, "error": str(exc)})


def main():
    server = ThreadingHTTPServer((HOST, PORT), EdgeTTSHandler)
    print(f"VoxFlow edge-tts Local backend running at http://{HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down edge-tts Local backend.", flush=True)
        server.server_close()


if __name__ == "__main__":
    main()
