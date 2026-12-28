#!/usr/bin/env bash
# Runs the conformance suite against a server binary on throwaway ports.
#   ./conformance.sh build/noray
set -euo pipefail
bin=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
cd "$(dirname "$0")"
export NORAY_HOST=127.0.0.1 NORAY_SOCKET_PORT=18890 NORAY_HTTP_PORT=18891 \
  NORAY_UDP_REGISTRAR_PORT=18809 NORAY_UDP_RELAY_PORTS=46000-46255
log=$(mktemp)
"$bin" >"$log" &
server=$!
trap 'kill $server 2>/dev/null || true; rm -f "$log"' EXIT
until grep -q 'Started noray' "$log"; do
  kill -0 $server || { cat "$log"; exit 1; }
  sleep 0.05
done
(cd conformance && node --test --test-concurrency=1 --test-reporter=spec ./*.test.mjs)
kill -0 $server # still alive
kill -TERM $server
wait $server # and it leaves with 0
