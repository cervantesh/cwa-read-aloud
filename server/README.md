# Voice gateway (optional)

A small Python service that gives the reader more voice engines than the
browser has:

| Engine | Kind | Needs |
|--------|------|-------|
| [Piper](https://github.com/OHF-Voice/piper1-gpl) | local, free, offline, runs on CPU | `piper-tts` and voice files |
| [ElevenLabs](https://elevenlabs.io) | cloud, paid (has a small free tier) | an API key |

The browser never sees API keys: it only talks to the gateway. Audio is cached
on disk, so rereading a passage costs nothing.

Word highlighting: ElevenLabs returns the time of every character, so words are
exact. Piper does not, so word times are estimated from the phonemes; they
drift a little on long sentences.

## Install (Linux, systemd user service)

```sh
mkdir -p ~/cwa-tts-gateway && cd ~/cwa-tts-gateway
curl -fsSLO https://raw.githubusercontent.com/cervantesh/cwa-read-aloud/main/server/gateway.py
curl -fsSLO https://raw.githubusercontent.com/cervantesh/cwa-read-aloud/main/server/requirements.txt
curl -fsSLO https://raw.githubusercontent.com/cervantesh/cwa-read-aloud/main/server/cwa-tts-gateway.service
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
mkdir -p voices && .venv/bin/python -m piper_tts.download_voices --data-dir voices en_US-lessac-high es_ES-davefx-medium
```

Voice list: <https://huggingface.co/rhasspy/piper-voices>.

Create `~/cwa-tts-gateway/gateway.env` (only `PIPER_VOICES_DIR` and
`GATEWAY_ALLOWED_ORIGINS` are required; see the top of `gateway.py` for all
settings):

```sh
GATEWAY_HOST=127.0.0.1
GATEWAY_PORT=5402
GATEWAY_ALLOWED_ORIGINS=https://your-cwa.example.net
PIPER_VOICES_DIR=/home/you/cwa-tts-gateway/voices
GATEWAY_CACHE_DIR=/home/you/cwa-tts-gateway/cache
# ELEVENLABS_API_KEY=...
# GATEWAY_TOKEN=some-long-random-string
```

Then:

```sh
chmod 600 gateway.env
mkdir -p ~/.config/systemd/user && cp cwa-tts-gateway.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now cwa-tts-gateway
curl http://127.0.0.1:5402/health
```

The page with CWA is HTTPS, so the gateway must be reachable over HTTPS too:
put it behind your reverse proxy (Caddy, nginx, Traefik) or, on a tailnet,
`sudo tailscale serve --bg --https=8443 http://127.0.0.1:5402`.
Do not expose it to the internet without `GATEWAY_TOKEN`, above all with an
ElevenLabs key.

## Connect the reader

Open a book › ⚙ Settings › 🔊 Read aloud › **Voice server**: enter the
gateway's HTTPS address (and the token, if you set one) and press **Connect**.
The gateway's voices appear in the voice list, marked "local server" or
"server, cloud".

## Tests

```sh
cd server && python3 -m unittest -v test_gateway
```
