#!/bin/sh
set -e

# Headed captures need an X server. Start one for every container; headless runs ignore it.
if [ -z "${DISPLAY:-}" ]; then
  Xvfb :99 -screen 0 1600x1200x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
  export DISPLAY=:99
  # Wait for the server to accept connections.
  i=0
  while ! xdpyinfo -display :99 >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -gt 50 ] && break
    sleep 0.1
  done
fi

# node_modules is mounted as a volume seeded from the image. If it is missing (fresh volume
# with an older image), install from the lockfile.
if [ ! -x /work/node_modules/.bin/tsx ]; then
  (cd /work && npm ci --no-audit --no-fund)
fi

exec "$@"
