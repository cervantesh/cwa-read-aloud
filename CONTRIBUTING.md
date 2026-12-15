# Contributing

Thanks for helping! Everyone is welcome: testers, translators, coders.

## The most useful thing right now: test reports

The extension has only been tested on Windows. If you try it on macOS, Linux,
Android, iOS, Firefox, Safari or another CWA version, please open a
[test report issue](../../issues/new/choose) saying what worked and what did not,
with your OS, browser, CWA version and the voice you used.

## Reporting bugs and asking for features

Use the issue templates. For bugs, include the browser console output
(F12 › Console) and, if you can, the book's language.

## Pull requests

1. Fork the repo and create a branch from `main`.
2. Keep changes focused: one fix or feature per pull request.
3. Test with the local harness (see the README) and, if you can, in a real CWA.
4. Make sure CI passes (`node --check src/tts.js`, `shellcheck install/*.sh`,
   harness build).
5. Describe what you tested, on which OS/browser and with which voice.

`main` is protected: every change goes through a pull request with passing CI
and a review.

### Code guidelines

- Plain JavaScript (ES5-style IIFE), no build step and no dependencies: the file
  is served as is by CWA.
- Never modify the book's DOM (it would break CFIs and bookmarks); use the CSS
  Custom Highlight API for any visual marking.
- User-visible strings go through `t(es, en)`. New languages are welcome.
- No calls to external services: the extension only uses what the browser offers.

## License

By contributing you agree that your contribution is licensed under
GPL-3.0-or-later, like the rest of the project.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
