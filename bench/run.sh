#!/usr/bin/env bash
# Benchmarks this server against noray-go and the original Node server, in
# local Docker containers with identical limits and settings. The method and
# the load generator are noray-go's (docs/adr/0003-benchmark-method.md).
# Images are built locally and never pushed.
#
#   NORAY_NODE_SRC=/path/to/foxssake/noray NORAY_GO_SRC=/path/to/noray-go \
#     bench/run.sh [all|images|idle|hosts|relay|sweep|cores|limits|report]
#
#   IMPLS     which servers, default "node go blood"; "bun" needs NORAY_BUN_SRC,
#             "before" (an older noray-blood) needs NORAY_BEFORE_SRC
#   REPEATS   runs of every scenario, default 3; the order rotates
#   MAX_LOAD  waits for the host's 1-minute load average to drop below this
#   LOCK      a file to hold during each measurement, for a shared machine
#   IDLE_ARGS, HOSTS_ARGS, RELAY_ARGS, SWEEP_ARGS
#             more flags for the load generator, such as "-warmup 2s -window 6s"
#   SKIP_BUILD=1  uses the images from last time
#
# Results: bench/results/<scenario>.jsonl, summary: bench/results/summary.md
set -euo pipefail

cd "$(dirname "$0")/.."
WHAT=${1:-all}
REPEATS=${REPEATS:-3}
IMPLS=${IMPLS:-"node go blood"}
NET=noray-bench
OUT=${OUT:-bench/results}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)

LIMITS=(--cpus=1 --memory=256m --memory-swap=256m --ulimit nofile=65536:65536)
# Benchmark config (both implementations): a bigger relay range (500 rooms x
# 6 players need 3000 relays) and bandwidth limits high enough to never
# interfere. The idle and "limits" scenarios use the defaults instead.
BENCH_ENV=(
  -e NORAY_UDP_RELAY_PORTS=46000-50999
  -e NORAY_UDP_RELAY_MAX_INDIVIDUAL_TRAFFIC=1Gb
  -e NORAY_UDP_RELAY_MAX_GLOBAL_TRAFFIC=100Gb
  -e NORAY_UDP_RELAY_MAX_LIFETIME_TRAFFIC=1Pb
)

build() {
  if [ -z "${SKIP_BUILD:-}" ]; then
    docker build --load -q -t noray-loadgen:bench bench/loadgen >/dev/null
    for impl in $IMPLS; do
      case $impl in
        blood) docker build --load -q -t noray-blood:bench . ;;
        go) docker build --load -q -t noray-go:bench "${NORAY_GO_SRC:?set NORAY_GO_SRC to a noray-go checkout}" ;;
        node) docker build --load -q -f bench/node/Dockerfile -t noray-node:bench "${NORAY_NODE_SRC:?set NORAY_NODE_SRC to noray 1.5.1}" ;;
        before) docker build --load -q -t noray-before:bench "${NORAY_BEFORE_SRC:?set NORAY_BEFORE_SRC to another checkout of noray-blood}" ;;
        bun) docker build --load -q -t noray-bun:bench "${NORAY_BUN_SRC:?set NORAY_BUN_SRC to noray 1.5.7}" ;;
      esac >/dev/null
    done
  fi
  docker network inspect $NET >/dev/null 2>&1 || docker network create $NET >/dev/null
}

host_load() { uptime | sed 's/.*averages*: *//; s/[, ].*//'; }

# Waits for a quiet machine, takes the lock, and names the turn's servers.
begin() { # scenario, impl, run
  while [ -n "${MAX_LOAD:-}" ] && awk "BEGIN { exit !($(host_load) > $MAX_LOAD) }"; do sleep 5; done
  if [ -n "${LOCK:-}" ]; then
    until (set -C; echo "noray-bench $$" >"$LOCK") 2>/dev/null; do sleep 5; done
    HELD=1
  fi
  LOAD=$(host_load)
  echo "== $1 $2 #$3 (load $LOAD)" >&2
}
end() {
  srv_rm
  if [ -n "${HELD:-}" ]; then rm -f "$LOCK"; HELD=; fi
}
trap end EXIT

# The servers in this run's order: each goes first in turn.
order() { # run
  local a=($IMPLS) n i; n=${#a[@]}
  for ((i = 0; i < n; i++)); do echo "${a[(i + $1) % n]}"; done
}

# Adds the host's load to each result line.
keep() { sed "s/^{/{\"host_load\":$LOAD,/" >>"$OUT/$1.jsonl"; }

srv_rm() { docker rm -f noray-srv >/dev/null 2>&1 || true; }

srv_start() { # impl, extra docker args...
  local impl=$1 try; shift
  # noray on Bun sometimes finds one of its own ports taken and exits, so a
  # server that dies while starting is started again, and written down.
  for try in 1 2 3 4 5 6; do
    srv_rm
    docker run -d --name noray-srv --network $NET "${LIMITS[@]}" "$@" noray-$impl:bench >/dev/null
    if wait_ready && started $impl; then return; fi
  done
  return 1
}

# Whether the server is still there a second after it took its first
# connection: on Bun the relay ports are bound later than that.
started() { # impl
  sleep 1
  if [ "$(docker inspect -f '{{.State.Running}}' noray-srv)" = true ]; then
    echo "$1 started" >>"$OUT/starts.txt"
  else
    echo "$1 failed: $(docker logs noray-srv 2>&1 | grep -m1 -i error)" | tee -a "$OUT/starts.txt" >&2
    return 1
  fi
}

wait_ready() {
  loadgen probe -server noray-srv -timeout 20s >/dev/null 2>&1
}

loadgen() {
  docker run --rm --network $NET --ulimit nofile=1048576:1048576 \
    -v /var/run/docker.sock:/var/run/docker.sock noray-loadgen:bench "$@"
}

startup() { # impl
  local line
  srv_rm
  docker create --name noray-srv --network $NET "${LIMITS[@]}" noray-$1:bench >/dev/null
  # probe starts first and polls every 1 ms until the TCP port accepts
  docker run -d --name noray-probe --network $NET -v /var/run/docker.sock:/var/run/docker.sock \
    noray-loadgen:bench probe -server noray-srv -container noray-srv -label $1 -scenario startup -timeout 20s >/dev/null
  sleep 1
  docker start noray-srv >/dev/null
  docker wait noray-probe >/dev/null
  line=$(docker logs noray-probe 2>/dev/null)
  docker rm -f noray-probe >/dev/null
  started $1 && [ -n "$line" ] && echo "$line" | keep startup
}

idle() {
  for i in $(seq "$REPEATS"); do
    for impl in $(order $i); do
      begin "idle/startup" $impl $i
      until startup $impl; do :; done
      loadgen idle -container noray-srv -label $impl -scenario idle-default-config ${IDLE_ARGS:-} | keep idle
      end
    done
  done
}

hosts() {
  for n in ${HOSTS_N:-100 1000 5000 20000}; do
    for i in $(seq "$REPEATS"); do
      for impl in $(order $i); do
        begin "hosts $n" $impl $i
        srv_start $impl "${BENCH_ENV[@]}"
        loadgen hosts -server noray-srv -container noray-srv -n $n -label $impl -scenario hosts-$n ${HOSTS_ARGS:-} | keep hosts
        end
      done
    done
  done
  for i in $(seq "$REPEATS"); do
    for impl in $(order $i); do
      begin "hosts baseline" $impl $i
      srv_start $impl "${BENCH_ENV[@]}"
      loadgen hosts -server noray-srv -container noray-srv -n 0 -label $impl -scenario hosts-0 ${HOSTS_ARGS:-} | keep hosts
      end
    done
  done
}

relay() {
  for rooms in ${ROOMS:-10 100 500}; do
    for i in $(seq "$REPEATS"); do
      for impl in $(order $i); do
        begin "relay $rooms rooms" $impl $i
        srv_start $impl "${BENCH_ENV[@]}"
        loadgen relay -server noray-srv -container noray-srv -rooms $rooms -players 6 -rate 30 \
          -label $impl -scenario relay-${rooms}x6-30hz ${RELAY_ARGS:-} | keep relay
        end
      done
    done
  done
}

sweep() {
  for i in $(seq "$REPEATS"); do
    for impl in $(order $i); do
      begin "sweep" $impl $i
      srv_start $impl "${BENCH_ENV[@]}"
      loadgen relay -server noray-srv -container noray-srv -rooms 50 -players 6 \
        -sweep ${SWEEP_HZ:-40,80,120,160,200,240,280,320,360,400,440,480,520,560,640,720,800,960} -max-loss 0.01 \
        -warmup 2s -window 8s -label $impl -scenario ${SWEEP_NAME:-sweep}-50x6 ${SWEEP_ARGS:-} | keep sweep
      end
    done
  done
}

# The sweep again with two CPUs, for the servers that can use more than one.
cores() {
  LIMITS[0]=--cpus=2
  for i in $(seq "$REPEATS"); do
    for impl in $(order $i); do
      begin "two CPUs" $impl $i
      srv_start $impl "${BENCH_ENV[@]}"
      loadgen relay -server noray-srv -container noray-srv -rooms 50 -players 6 \
        -sweep 200,320,400,440,480,520,560,600,640,720,800 -max-loss 0.01 \
        -warmup 2s -window 8s -label $impl -scenario sweep-2cpu-50x6 | keep cores
      end
    done
  done
  LIMITS[0]=--cpus=1
}

limits() {
  for i in $(seq "$REPEATS"); do
    for impl in $(order $i); do
      begin "default limits" $impl $i
      srv_start $impl
      loadgen relay -server noray-srv -container noray-srv -rooms 10 -players 6 -rate 30 -window 10s \
        -metrics-port 8891 -label $impl -scenario limits-default-10x6-30hz-60-200B | keep limits
      srv_start $impl
      loadgen relay -server noray-srv -container noray-srv -rooms 10 -players 6 -rate 30 -window 10s \
        -min-size 1000 -max-size 1200 -metrics-port 8891 \
        -label $impl -scenario limits-default-10x6-30hz-1000-1200B | keep limits || true
      docker logs noray-srv 2>&1 | grep -m1 -E 'Bandwidth limit|AssertionError' >&2 || true
      end
    done
  done
}

images() {
  for impl in $IMPLS; do
    printf '{"mode":"image","impl":"%s","scenario":"image","size_bytes":%s}\n' $impl \
      "$(docker image inspect noray-$impl:bench --format '{{.Size}}')"
  done >"$OUT/images.jsonl"
}

build
case $WHAT in
  all) images; idle; hosts; relay; sweep; cores; limits ;;
  report) ;;
  *) $WHAT ;;
esac
docker run --rm -v "$OUT":/r noray-loadgen:bench report $(cd "$OUT" && ls *.jsonl | sed "s#^#/r/#") >"$OUT/summary.md"
cat "$OUT/summary.md"
