"""Download the CWA reader files the local test page needs into upstream/.

Usage: python dev/fetch_upstream.py [git ref, default v4.0.8]
Files come from https://github.com/crocodilestick/Calibre-Web-Automated (GPL-3.0).
"""
import pathlib
import sys
import urllib.request

REF = sys.argv[1] if len(sys.argv) > 1 else "v4.0.8"
BASE = "https://raw.githubusercontent.com/crocodilestick/Calibre-Web-Automated/%s/cps/" % REF
FILES = [
    "templates/read.html",
    "static/css/epub_themes.css",
    "static/css/libs/normalize.css",
    "static/css/main.css",
    "static/css/popup.css",
    "static/css/reader.css",
    "static/img/loader.gif",
    "static/js/compress/jszip_epub.min.js",
    "static/js/libs/epub.min.js",
    "static/js/libs/jquery.min.js",
    "static/js/libs/reader.min.js",
    "static/js/libs/screenfull.min.js",
    "static/js/reading/epub-progress.js",
    "static/js/reading/epub.js",
]
root = pathlib.Path(__file__).resolve().parent.parent / "upstream"
for f in FILES:
    dest = root / f
    dest.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(BASE + f) as r:
        dest.write_bytes(r.read())
    print("ok", f)
