#!/bin/sh
# After updating the CWA image, tell whether its read.html changed compared to
# the copy your patched read.html was built from.
#
# Usage:
#   sh check-upstream.sh CONTAINER_NAME read.html.upstream.sha256
#
# read.html.upstream.sha256 is written by the install steps in the README
# (sha256sum of the ORIGINAL read.html). Exit code 1 means: rebuild read.html.
set -eu
C=${1:?usage: check-upstream.sh CONTAINER_NAME read.html.upstream.sha256}
SUMFILE=${2:?usage: check-upstream.sh CONTAINER_NAME read.html.upstream.sha256}
DOCKER=${DOCKER:-docker}
IMG=$($DOCKER inspect -f '{{.Config.Image}}' "$C")
NOW=$($DOCKER run --rm --entrypoint cat "$IMG" /app/calibre-web-automated/cps/templates/read.html | sha256sum | cut -d' ' -f1)
BASE=$(cut -d' ' -f1 "$SUMFILE")
if [ "$NOW" = "$BASE" ]; then
  echo "OK: read.html in $IMG is unchanged"
else
  echo "CHANGED: read.html in $IMG differs; rebuild your patched read.html from the new original"
  exit 1
fi
