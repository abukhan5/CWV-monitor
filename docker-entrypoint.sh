#!/bin/sh
# Hand the data folder to the unprivileged user (a mounted volume is often owned
# by root), then drop root. If the host does not allow that, run as we are.
set -e
DATA_DIR="${DATA_DIR:-/app/data}"
mkdir -p "$DATA_DIR" 2>/dev/null || true
if [ "$(id -u)" = "0" ] && chown -R node:node "$DATA_DIR" 2>/dev/null \
   && setpriv --reuid=node --regid=node --init-groups true 2>/dev/null; then
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
