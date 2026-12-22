# CWA Read Aloud

Read-aloud (text-to-speech) for the EPUB reader of
[Calibre-Web-Automated](https://github.com/crocodilestick/Calibre-Web-Automated) (CWA).
It adds a speaker button to the reader's top bar that reads the book with the
voices your browser already has, highlights the sentence and the word being
read, and turns the pages for you.

*En español más abajo.*

> **Status: early, tested on Windows only.** So far it has only been tested on
> Windows 11 with the built-in Windows voices and Microsoft Edge's voices,
> against CWA v4.0.8. macOS, Linux, Android and iOS are untested. Reports from
> other systems are very welcome (see [Contributing](CONTRIBUTING.md)).

## Features

- Uses the browser's [Web Speech API](https://developer.mozilla.org/docs/Web/API/Web_Speech_API):
  no server, no API keys, no extra service.
  - **Edge on Windows**: installed Windows voices plus Edge's online "Natural" voices.
  - **Chrome on Windows**: installed Windows voices plus Google voices.
- Picks a voice in the book's language and remembers your choice per language.
- Highlights the current sentence and word (colors are configurable) with the
  [CSS Custom Highlight API](https://developer.mozilla.org/docs/Web/API/CSS_Custom_Highlight_API).
  The book's DOM is never modified, so CFIs, bookmarks and other extensions keep working.
- Follows the reading across pages and chapters (also in two-column mode).
- Start reading at the current page, at selected text, at a point you click
  ("👆 From here"), or at one of the book's bookmarks.
- Controls: previous/next sentence, play/pause, stop, voice, speed (0.5×–2.5×).
- Settings live in the reader's own ⚙ Settings dialog ("🔊 Read aloud"):
  voice, speed, word highlight, highlight colors, open the bar automatically.
- Optional **voice gateway** for more engines: [Piper](https://github.com/OHF-Voice/piper1-gpl)
  (local, free, offline) and [ElevenLabs](https://elevenlabs.io) (cloud, API key
  kept on the server). See [server/README.md](server/README.md).
- Interface in English, or in Spanish when the browser's main language is Spanish
  (force one with `localStorage.setItem("cwa.tts.lang", "en")` or `"es"`).

## How it works

Two files are mounted read-only into the CWA container:

| File | Goes to |
|------|---------|
| `src/tts.js` | `/app/calibre-web-automated/cps/static/js/reading/tts.js` |
| your patched `read.html` | `/app/calibre-web-automated/cps/templates/read.html` |

The patched `read.html` is CWA's own template with one extra `<script>` line
right after `epub-progress.js`. Nothing else in CWA changes.

## Install (Docker Compose)

Run these on the machine that runs CWA, in the folder with your `docker-compose.yml`
(the container is assumed to be called `calibre-web-automated`; adjust if not).

```sh
mkdir -p reader-ext
curl -fsSL https://raw.githubusercontent.com/cervantesh/cwa-read-aloud/main/src/tts.js -o reader-ext/tts.js
curl -fsSL https://raw.githubusercontent.com/cervantesh/cwa-read-aloud/main/install/patch-read-html.sh -o reader-ext/patch-read-html.sh
docker cp calibre-web-automated:/app/calibre-web-automated/cps/templates/read.html reader-ext/read.html.orig
sha256sum reader-ext/read.html.orig > reader-ext/read.html.upstream.sha256
sh reader-ext/patch-read-html.sh reader-ext/read.html.orig > reader-ext/read.html
```

Then add the two volume lines from [`install/compose.example.yaml`](install/compose.example.yaml)
to your CWA service and recreate it:

```sh
docker compose up -d
```

Open a book in the web reader: the speaker icon is at the left of the top-right buttons.

**Undo:** remove the two volume lines and run `docker compose up -d` again.

### After updating CWA

The mounted `read.html` hides the one in a new image. If an update changes CWA's
`read.html`, rebuild yours from the new original (same three last commands above).
[`install/check-upstream.sh`](install/check-upstream.sh) tells you whether that is needed:

```sh
sh check-upstream.sh calibre-web-automated reader-ext/read.html.upstream.sha256
```

### Getting better voices on Windows

Settings › Time & language › Speech › *Manage voices* › Add voices. Microsoft
Edge also offers its "Natural" online voices without installing anything.
Voices installed for Windows Narrator's "natural voices" feature are not exposed
to browsers.

### More voices: the optional voice gateway

[`server/`](server/README.md) has a small Python service that adds Piper (local
neural voices, free and offline) and ElevenLabs (cloud). Install it on any
machine, then set its address in ⚙ Settings › Read aloud › Voice server.

## Develop and test locally (without CWA)

```sh
python dev/fetch_upstream.py            # downloads CWA v4.0.8 reader files into upstream/
cp /path/to/any-book.epub test-books/book.epub
python dev/build_harness.py book.epub   # builds dev/index.html
python -m http.server 8000 --bind 127.0.0.1
```

Open <http://127.0.0.1:8000/dev/index.html>. In the browser console,
`window.cwaTts` exposes `play`, `pause`, `stop`, `skip`, `state`… for debugging.

## License

[GPL-3.0-or-later](LICENSE), the same license as CWA, whose `read.html`
this project patches.

---

## En español

Lectura en voz alta para el lector EPUB de Calibre-Web-Automated. Añade un
botón de altavoz que lee el libro con las voces del navegador, resalta la frase
y la palabra que lee y pasa las páginas solo. Puede empezar en la página
actual, en un texto seleccionado, en un punto que señales con un clic o en un
marcador. Se configura en el ⚙ del propio lector.

**Estado:** por ahora solo está probado en Windows 11, con las voces de Windows
y las de Microsoft Edge, en CWA v4.0.8. Si lo pruebas en otro sistema, cuéntalo
en un issue. La instalación es la misma de arriba.
