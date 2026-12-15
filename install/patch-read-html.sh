#!/bin/sh
# Add the read-aloud <script> line to a Calibre-Web-Automated read.html.
#
# Usage:
#   sh patch-read-html.sh ORIGINAL_read.html > read.html
#
# The line goes right after the epub-progress.js <script> line. The script is
# idempotent (an already patched file is printed unchanged) and fails if it
# cannot find that anchor, so a CWA update that reshapes the template is
# noticed instead of silently producing a broken reader.
set -eu
IN=${1:?usage: patch-read-html.sh ORIGINAL_read.html}
LINE="      <script src=\"{{ url_for('static', filename='js/reading/tts.js') }}\"></script>"
if grep -q "js/reading/tts.js" "$IN"; then
  cat "$IN"
  exit 0
fi
if ! grep -q "filename='js/reading/epub-progress.js'" "$IN"; then
  echo "patch-read-html.sh: epub-progress.js <script> line not found in $IN" >&2
  exit 1
fi
awk -v line="$LINE" '{ print } /filename=.js\/reading\/epub-progress\.js./ && !done { print line; done = 1 }' "$IN"
