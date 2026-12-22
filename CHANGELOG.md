# Changelog

## 0.1.0 – 2026-12-15

First public version.

- Read aloud with the browser's voices, sentence and word highlight, page and
  chapter following.
- Start at the current page, at the selection, at a clicked point or at a bookmark.
- Settings section in the reader's ⚙ dialog.
- Install helper `install/patch-read-html.sh` and `install/check-upstream.sh`.
- Tested only on Windows 11 (Windows and Edge voices) with CWA v4.0.8.

## Unreleased

- Optional voice gateway (`server/`) with Piper (local) and ElevenLabs (cloud)
  engines, audio cache and CORS/token protection. The reader lists its voices
  next to the browser's, plays them with word highlighting and prefetches the
  next sentence. Set it in ⚙ › Read aloud › Voice server. Piper tested on a
  Debian 13 machine; ElevenLabs tested only against a mocked API.

- The interface now follows the browser's main language: English unless it is
  Spanish. `localStorage` key `cwa.tts.lang` (`en`/`es`) forces one.
- iOS Safari: speech is unlocked on the first tap and the first sentence is
  spoken inside the tap, so playback can start (untested on a real iPhone).
- Phones and narrow windows: the bar docks full-width at the bottom with bigger
  touch targets and 16px controls.
