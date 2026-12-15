"""Build dev/index.html: CWA's reader page with tts.js, runnable without CWA.

Usage:
  python dev/fetch_upstream.py          # once: download CWA's reader files
  python dev/build_harness.py book.epub # book.epub must be in test-books/
  python -m http.server 8000 --bind 127.0.0.1
  open http://127.0.0.1:8000/dev/index.html
"""
import io, re, subprocess, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
book = sys.argv[1] if len(sys.argv) > 1 else "book.epub"
upstream = root / "upstream" / "templates" / "read.html"
if not upstream.exists():
    sys.exit("run dev/fetch_upstream.py first")
html = subprocess.run(["sh", str(root / "install" / "patch-read-html.sh"), str(upstream)],
                      check=True, capture_output=True).stdout.decode("utf-8")
def static(m):
    f = m.group(1)
    if f == "js/reading/tts.js":
        return "/src/tts.js"
    return "/upstream/static/" + f
html = re.sub(r"\{\{\s*url_for\('static', filename='([^']+)'\)\s*\}\}", static, html)
rep = {
    "{{_('epub Reader')}} | {{title}}": "Test reader | " + book,
    "{{ csrf_token() }}": "x",
    "{{ url_for('web.index') }}": "#",
    "{{ url_for('web.set_bookmark', book_id=bookid, book_format=book_format|upper) }}": "/bookmark",
    "{{ url_for('web.serve_book', book_id=bookid, book_format=book_format, anyname='file.epub') }}": "/test-books/" + book,
    "{{ bookmark.bookmark_key if bookmark != None }}": "",
    "{{ current_user.is_authenticated | tojson }}": "",
    "{{ kosync_progress | tojson if kosync_progress is not none else 'null' }}": "null",
}
for k, v in rep.items():
    assert k in html, k
    html = html.replace(k, v)
html = re.sub(r"\{%.*?%\}.*?\{%\s*endif\s*%\}", "", html, flags=re.S)
html = re.sub(r"\{\{_\('([^']*)'\)\}\}|\{\{ _\('([^']*)'\) \}\}", lambda m: m.group(1) or m.group(2), html)
assert "{{" not in html and "{%" not in html, re.findall(r"\{[{%].{0,60}", html)
io.open(root / "dev" / "index.html", "w", encoding="utf-8").write(html)
print("ok", book)
