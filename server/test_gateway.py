import base64
import io
import json
import tempfile
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer

import gateway as g


class FakeEngine:
    name = "fake"

    def __init__(self):
        self.calls = 0

    def voices(self):
        return [{"id": "fake:one", "name": "One", "lang": "en-US", "engine": "fake", "local": True}]

    def speak(self, voice_id, text):
        self.calls += 1
        return {"mime": "audio/wav", "audio": b"RIFF", "duration_ms": 1000,
                "words": g.proportional_timings(text, 1000)}


class TimingTests(unittest.TestCase):
    def test_proportional_by_characters(self):
        self.assertEqual(g.proportional_timings("ab cd", 1000), [[0, 2, 0], [3, 5, 500]])

    def test_weights_used_when_counts_match(self):
        self.assertEqual(g.proportional_timings("a bb", 900, [1, 2]), [[0, 1, 0], [2, 4, 300]])

    def test_weights_ignored_when_counts_differ(self):
        self.assertEqual(g.proportional_timings("a bb", 900, [1]), [[0, 1, 0], [2, 4, 300]])

    def test_character_alignment(self):
        text = "Hi you"
        starts = [0.0, 0.1, 0.2, 0.3, 0.4, 0.5]
        self.assertEqual(g.timings_from_characters(text, list(text), starts), [[0, 2, 0], [3, 6, 300]])

    def test_character_alignment_mismatch(self):
        self.assertIsNone(g.timings_from_characters("Hi", ["H"], [0.0]))


class ElevenLabsTests(unittest.TestCase):
    def test_speak_parses_alignment(self):
        text = "Hola mundo"
        reply = {"audio_base64": base64.b64encode(b"ID3").decode(),
                 "alignment": {"characters": list(text),
                               "character_start_times_seconds": [i * 0.1 for i in range(len(text))],
                               "character_end_times_seconds": [i * 0.1 + 0.1 for i in range(len(text))]}}
        seen = {}

        def opener(req, timeout):
            seen["url"] = req.full_url
            seen["key"] = req.headers.get("Xi-api-key")
            return io.BytesIO(json.dumps(reply).encode())

        e = g.ElevenLabsEngine("k", opener=opener)
        out = e.speak("elevenlabs:abc123", text)
        self.assertIn("/v1/text-to-speech/abc123/with-timestamps", seen["url"])
        self.assertEqual(seen["key"], "k")
        self.assertEqual(out["audio"], b"ID3")
        self.assertEqual(out["words"], [[0, 4, 0], [5, 10, 500]])
        self.assertEqual(out["duration_ms"], 1000)

    def test_rejects_bad_voice_id(self):
        e = g.ElevenLabsEngine("k", opener=lambda *a, **k: None)
        with self.assertRaises(g.GatewayError):
            e.speak("elevenlabs:../x", "hi")


class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.engine = FakeEngine()
        self.tmp = tempfile.TemporaryDirectory()
        cache = g.AudioCache(self.tmp.name, 1)
        gw = g.Gateway([self.engine], ["https://books.example"], "secret", 50, cache)
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), g.make_handler(gw))
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = "http://127.0.0.1:%d" % self.srv.server_address[1]

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.tmp.cleanup()

    def call(self, path, body=None, token="secret", origin="https://books.example"):
        headers = {"Origin": origin, "Content-Type": "application/json"}
        if token:
            headers["X-Gateway-Token"] = token
        req = urllib.request.Request(self.url + path, headers=headers,
                                     data=json.dumps(body).encode() if body is not None else None)
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, dict(r.headers), json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), json.loads(e.read())

    def test_voices_and_cors(self):
        status, headers, doc = self.call("/v1/voices")
        self.assertEqual(status, 200)
        self.assertEqual(doc["voices"][0]["id"], "fake:one")
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "https://books.example")

    def test_no_cors_for_other_origins(self):
        _, headers, _ = self.call("/v1/voices", origin="https://evil.example")
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def test_token_required(self):
        status, _, _ = self.call("/v1/voices", token="")
        self.assertEqual(status, 401)

    def test_speak_and_cache(self):
        status, _, doc = self.call("/v1/speak", {"voice": "fake:one", "text": "hello there"})
        self.assertEqual(status, 200)
        self.assertEqual(base64.b64decode(doc["audio"]), b"RIFF")
        self.assertEqual(doc["words"][1][:2], [6, 11])
        self.call("/v1/speak", {"voice": "fake:one", "text": "hello there"})
        self.assertEqual(self.engine.calls, 1)

    def test_limits_and_errors(self):
        self.assertEqual(self.call("/v1/speak", {"voice": "fake:one", "text": "x" * 51})[0], 413)
        self.assertEqual(self.call("/v1/speak", {"voice": "nope:one", "text": "hi"})[0], 404)
        self.assertEqual(self.call("/v1/speak", {"voice": "fake:one", "text": " "})[0], 400)


if __name__ == "__main__":
    unittest.main()
