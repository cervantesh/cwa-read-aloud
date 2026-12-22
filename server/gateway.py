"""Voice gateway for CWA Read Aloud.

A small HTTP service that turns text into speech with engines the browser does
not have: Piper (local, free, offline) and ElevenLabs (cloud, needs an API key).
The reader page calls it; API keys stay on the server.

API
  GET  /v1/voices  -> {"voices": [{"id", "name", "lang", "engine", "local"}]}
  POST /v1/speak   {"voice": id, "text": str}
                   -> {"mime", "audio" (base64), "duration_ms",
                       "words": [[char_start, char_end, start_ms], ...]}

Configuration (environment variables)
  GATEWAY_HOST            listen address (default 127.0.0.1)
  GATEWAY_PORT            listen port (default 5402)
  GATEWAY_ALLOWED_ORIGINS comma-separated origins allowed by CORS, e.g.
                          https://books.example.net (default: none)
  GATEWAY_TOKEN           optional shared token; clients send X-Gateway-Token
  GATEWAY_MAX_CHARS       longest text per request (default 1200)
  GATEWAY_CACHE_DIR       audio cache folder (default: no cache)
  GATEWAY_CACHE_MAX_MB    cache size limit (default 500)
  PIPER_VOICES_DIR        folder with Piper *.onnx + *.onnx.json voices
  ELEVENLABS_API_KEY      enables ElevenLabs
  ELEVENLABS_MODEL        model id (default eleven_multilingual_v2)
"""

import base64
import hashlib
import io
import json
import os
import pathlib
import re
import threading
import time
import urllib.error
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WORD_RE = re.compile(r"[^\s]+")


class GatewayError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def word_spans(text):
    """[(start, end)] of the whitespace-separated words of text."""
    return [(m.start(), m.end()) for m in WORD_RE.finditer(text)]


def proportional_timings(text, duration_ms, weights=None):
    """Estimate when each word starts, spreading duration_ms over the words.

    weights: optional per-word weights (e.g. phoneme counts); character
    counts are used when missing or when their number does not match.
    """
    spans = word_spans(text)
    if not spans:
        return []
    if not weights or len(weights) != len(spans):
        weights = [end - start for start, end in spans]
    total = float(sum(weights)) or 1.0
    out, acc = [], 0.0
    for (start, end), w in zip(spans, weights):
        out.append([start, end, int(round(duration_ms * acc / total))])
        acc += w
    return out


def timings_from_characters(text, chars, starts):
    """Word start times from per-character alignment (ElevenLabs style).

    chars/starts follow the input text character by character; when they do
    not line up with text, fall back to proportional timings.
    """
    if "".join(chars) != text or len(starts) != len(chars):
        return None
    return [[s, e, int(round(starts[s] * 1000))] for s, e in word_spans(text)]


# --------------------------------------------------------------- engines


class PiperEngine:
    name = "piper"

    def __init__(self, voices_dir):
        self.dir = pathlib.Path(voices_dir)
        self._loaded = {}
        self._lock = threading.Lock()

    def voices(self):
        out = []
        for cfg in sorted(self.dir.glob("*.onnx.json")):
            stem = cfg.name[: -len(".onnx.json")]
            try:
                meta = json.loads(cfg.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            lang = (meta.get("language") or {}).get("code") or stem.split("-")[0]
            parts = stem.split("-")
            label = parts[1] if len(parts) > 1 else stem
            quality = parts[2] if len(parts) > 2 else ""
            out.append({
                "id": "piper:" + stem,
                "name": "%s (Piper%s)" % (label.capitalize(), ", " + quality if quality else ""),
                "lang": lang.replace("_", "-"),
                "engine": "piper",
                "local": True,
            })
        return out

    def _voice(self, stem):
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", stem):
            raise GatewayError(400, "bad voice id")
        with self._lock:
            if stem not in self._loaded:
                model = self.dir / (stem + ".onnx")
                if not model.exists():
                    raise GatewayError(404, "unknown voice")
                from piper_tts import PiperVoice  # imported lazily: optional dependency
                self._loaded[stem] = PiperVoice.load(str(model))
            return self._loaded[stem]

    def speak(self, voice_id, text):
        voice = self._voice(voice_id.split(":", 1)[1])
        pcm, weights, rate = bytearray(), [], 22050
        for chunk in voice.synthesize(text):
            rate = chunk.sample_rate
            pcm += chunk.audio_int16_bytes
            weights += [len(w) for w in "".join(chunk.phonemes).split(" ") if w]
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(bytes(pcm))
        duration_ms = int(len(pcm) / 2 / rate * 1000)
        return {
            "mime": "audio/wav",
            "audio": buf.getvalue(),
            "duration_ms": duration_ms,
            "words": proportional_timings(text, duration_ms, weights),
        }


class ElevenLabsEngine:
    name = "elevenlabs"
    base = "https://api.elevenlabs.io"

    def __init__(self, api_key, model="eleven_multilingual_v2", opener=None):
        self.key = api_key
        self.model = model
        self.open = opener or urllib.request.urlopen
        self._voices = None
        self._voices_at = 0.0

    def _request(self, method, path, body=None):
        req = urllib.request.Request(self.base + path, method=method, headers={
            "xi-api-key": self.key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }, data=json.dumps(body).encode("utf-8") if body is not None else None)
        try:
            with self.open(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise GatewayError(502, "ElevenLabs answered %s" % e.code)
        except urllib.error.URLError:
            raise GatewayError(502, "ElevenLabs is unreachable")

    def voices(self):
        if self._voices is None or time.time() - self._voices_at > 600:
            data = self._request("GET", "/v1/voices")
            self._voices = [{
                "id": "elevenlabs:" + v["voice_id"],
                "name": "%s (ElevenLabs)" % v.get("name", v["voice_id"]),
                "lang": "multi",
                "engine": "elevenlabs",
                "local": False,
            } for v in data.get("voices", [])]
            self._voices_at = time.time()
        return self._voices

    def speak(self, voice_id, text):
        vid = voice_id.split(":", 1)[1]
        if not re.fullmatch(r"[A-Za-z0-9]+", vid):
            raise GatewayError(400, "bad voice id")
        data = self._request(
            "POST",
            "/v1/text-to-speech/%s/with-timestamps?output_format=mp3_44100_128" % vid,
            {"text": text, "model_id": self.model},
        )
        audio = base64.b64decode(data.get("audio_base64", ""))
        al = data.get("alignment") or {}
        ends = al.get("character_end_times_seconds") or [0]
        duration_ms = int(round(max(ends) * 1000))
        words = timings_from_characters(
            text, al.get("characters") or [], al.get("character_start_times_seconds") or [])
        return {
            "mime": "audio/mpeg",
            "audio": audio,
            "duration_ms": duration_ms,
            "words": words if words is not None else proportional_timings(text, duration_ms),
        }


# ----------------------------------------------------------------- cache


class AudioCache:
    def __init__(self, folder, max_mb):
        self.dir = pathlib.Path(folder)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.max_bytes = max_mb * 1024 * 1024
        self._lock = threading.Lock()

    @staticmethod
    def key(voice_id, text):
        return hashlib.sha256((voice_id + "\0" + text).encode("utf-8")).hexdigest()

    def get(self, key):
        p = self.dir / (key + ".json")
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        os.utime(p)
        data["audio"] = base64.b64decode(data["audio"])
        return data

    def put(self, key, result):
        doc = dict(result, audio=base64.b64encode(result["audio"]).decode("ascii"))
        with self._lock:
            tmp = self.dir / (key + ".tmp")
            tmp.write_text(json.dumps(doc), encoding="utf-8")
            tmp.replace(self.dir / (key + ".json"))
            self._trim()

    def _trim(self):
        files = sorted(self.dir.glob("*.json"), key=lambda p: p.stat().st_mtime)
        total = sum(p.stat().st_size for p in files)
        while files and total > self.max_bytes:
            p = files.pop(0)
            total -= p.stat().st_size
            p.unlink(missing_ok=True)


# ---------------------------------------------------------------- server


class Gateway:
    def __init__(self, engines, allowed_origins=(), token="", max_chars=1200, cache=None):
        self.engines = {e.name: e for e in engines}
        self.allowed_origins = set(allowed_origins)
        self.token = token
        self.max_chars = max_chars
        self.cache = cache

    def voices(self):
        out = []
        for e in self.engines.values():
            try:
                out += e.voices()
            except GatewayError:
                continue  # one engine down must not hide the others
        return out

    def speak(self, voice_id, text):
        if not isinstance(voice_id, str) or ":" not in voice_id:
            raise GatewayError(400, "voice is required")
        if not isinstance(text, str) or not text.strip():
            raise GatewayError(400, "text is required")
        if len(text) > self.max_chars:
            raise GatewayError(413, "text is longer than %d characters" % self.max_chars)
        engine = self.engines.get(voice_id.split(":", 1)[0])
        if engine is None:
            raise GatewayError(404, "engine not enabled")
        key = AudioCache.key(voice_id, text) if self.cache else None
        result = self.cache.get(key) if key else None
        if result is None:
            result = engine.speak(voice_id, text)
            if key:
                self.cache.put(key, result)
        return dict(result, audio=base64.b64encode(result["audio"]).decode("ascii"))


def make_handler(gw):
    class Handler(BaseHTTPRequestHandler):
        server_version = "cwa-tts-gateway"

        def log_message(self, fmt, *args):  # no request text in the logs
            pass

        def _cors(self):
            origin = self.headers.get("Origin", "")
            if origin and origin in gw.allowed_origins:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Gateway-Token")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Max-Age", "600")

        def _send(self, status, doc):
            body = json.dumps(doc).encode("utf-8")
            self.send_response(status)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _authorized(self):
            if gw.token and self.headers.get("X-Gateway-Token", "") != gw.token:
                self._send(401, {"error": "bad or missing token"})
                return False
            return True

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_GET(self):
            if self.path == "/health":
                self._send(200, {"ok": True, "engines": sorted(gw.engines)})
            elif self.path == "/v1/voices":
                if self._authorized():
                    self._send(200, {"voices": gw.voices()})
            else:
                self._send(404, {"error": "not found"})

        def do_POST(self):
            if self.path != "/v1/speak":
                self._send(404, {"error": "not found"})
                return
            if not self._authorized():
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length > 64 * 1024:
                    raise GatewayError(413, "request too large")
                req = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                self._send(200, gw.speak(req.get("voice"), req.get("text")))
            except GatewayError as e:
                self._send(e.status, {"error": e.message})
            except ValueError:
                self._send(400, {"error": "invalid JSON"})

    return Handler


def gateway_from_env(env=os.environ):
    engines = []
    if env.get("PIPER_VOICES_DIR"):
        engines.append(PiperEngine(env["PIPER_VOICES_DIR"]))
    if env.get("ELEVENLABS_API_KEY"):
        engines.append(ElevenLabsEngine(env["ELEVENLABS_API_KEY"],
                                        env.get("ELEVENLABS_MODEL", "eleven_multilingual_v2")))
    cache = None
    if env.get("GATEWAY_CACHE_DIR"):
        cache = AudioCache(env["GATEWAY_CACHE_DIR"], int(env.get("GATEWAY_CACHE_MAX_MB", "500")))
    origins = [o.strip() for o in env.get("GATEWAY_ALLOWED_ORIGINS", "").split(",") if o.strip()]
    return Gateway(engines, origins, env.get("GATEWAY_TOKEN", ""),
                   int(env.get("GATEWAY_MAX_CHARS", "1200")), cache)


def main():
    gw = gateway_from_env()
    host = os.environ.get("GATEWAY_HOST", "127.0.0.1")
    port = int(os.environ.get("GATEWAY_PORT", "5402"))
    print("cwa-tts-gateway on %s:%d, engines: %s" % (host, port, ", ".join(sorted(gw.engines)) or "none"),
          flush=True)
    ThreadingHTTPServer((host, port), make_handler(gw)).serve_forever()


if __name__ == "__main__":
    main()
