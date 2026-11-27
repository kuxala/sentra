#!/usr/bin/env bash
# Runs ON THE VPS. Infra capacity benchmark: concurrency ladder per execution mode, with safety aborts.
#   bench.sh <run_name> <mode:contexts|processes|containers> <agents> <headed 0|1> <capture none|stream|video>
#   bench.sh matrix            # the full ladder used for the report
# Every run writes /root/qalab/bench2/<run>/{samples.csv,meta.json,agent-*.jsonl}.
set -uo pipefail
Q=/root/qalab; B=$Q/bench2; PW=mcr.microsoft.com/playwright:v1.49.1-noble; NET=qalab-net
mkdir -p "$B"
BRIDGE=br-$(docker network inspect -f '{{.Id}}' $NET | cut -c1-12)

avail_mb() { awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo; }
swap_mb() { awk '/SwapTotal/{t=$2}/SwapFree/{f=$2}END{print int((t-f)/1024)}' /proc/meminfo; }

sampler() { # 1 s samples: t,cpu%,used_mb,avail_mb,swap_mb,load1,disk_write_kb,net_bytes; writes ABORT on breach
  local dir=$1 a b c d e f g h idle total pidle ptotal over=0 swap0; swap0=$(swap_mb)
  read -r _ a b c d e f g h _ < /proc/stat; pidle=$((d + e)); ptotal=$((a + b + c + d + e + f + g + h))
  echo "t,cpu,used_mb,avail_mb,swap_mb,load1,disk_write_kb,net_bytes" > "$dir/samples.csv"
  while [ ! -f "$dir/STOP" ]; do
    sleep 1
    read -r _ a b c d e f g h _ < /proc/stat; idle=$((d + e)); total=$((a + b + c + d + e + f + g + h))
    local cpu=$((100 * ((total - ptotal) - (idle - pidle)) / (total - ptotal))); pidle=$idle; ptotal=$total
    local av; av=$(avail_mb); local used=$(( $(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo) - av ))
    local l; l=$(cut -d' ' -f1 /proc/loadavg); local s; s=$(swap_mb)
    local dw; dw=$(awk '$3=="sda"{print $10/2}' /proc/diskstats)
    local nb; nb=$(( $(cat /sys/class/net/$BRIDGE/statistics/rx_bytes) + $(cat /sys/class/net/$BRIDGE/statistics/tx_bytes) ))
    echo "$(date +%s.%N | cut -c1-14),$cpu,$used,$av,$s,$l,$dw,$nb" >> "$dir/samples.csv"
    if awk "BEGIN{exit !($l>15)}"; then over=$((over + 1)); else over=0; fi
    local reason=""
    [ "$over" -gt 30 ] && reason="load1>15 for >30s"
    [ $((s - swap0)) -gt 500 ] && reason="swap +$((s - swap0))MB"
    [ "$av" -lt 2000 ] && reason="available ${av}MB"
    if [ -n "$reason" ] && [ ! -f "$dir/ABORT" ]; then echo "$reason" > "$dir/ABORT"; docker kill $(docker ps -q --filter name=bench-agent) >/dev/null 2>&1; fi
  done
}

wait_idle() { sleep 10; }  # CPU% is sampled from /proc/stat (instant), so a short fixed cooldown is enough

run() {
  local name=$1 mode=$2 agents=$3 headed=$4 capture=$5 dir=$B/$1
  rm -rf "$dir"; mkdir -p "$dir"; wait_idle
  local wrap="node /bench/agent.js"; [ "$headed" = 1 ] && wrap="xvfb-run -a -s '-screen 0 1280x800x24' node /bench/agent.js"
  local envs=(-e MODE="$mode" -e HEADED="$headed" -e CAPTURE="$capture" -e ITER="${ITER:-2}" -e BASE=http://bench-testapp:8099 -e OUT=/out -e DUMP="${DUMP:-0}")
  local t0; t0=$(date +%s.%N)
  sampler "$dir" & local sp=$!
  if [ "$mode" = containers ]; then
    for i in $(seq 0 $((agents - 1))); do
      docker run -d --rm --name "bench-agent-$i" --network $NET --init --memory 1g --memory-swap 1g --shm-size 256m --ipc=private \
        -v "$Q/bench2-src":/bench:ro -v "$Q/app/node_modules":/bench/node_modules:ro -v "$dir":/out \
        "${envs[@]}" -e MODE=processes -e AGENTS=1 -e ID_OFFSET="$i" $PW sh -c "$wrap" >/dev/null
    done
  else
    docker run -d --rm --name bench-agent-0 --network $NET --init --memory 9g --memory-swap 9g --shm-size 2g \
      -v "$Q/bench2-src":/bench:ro -v "$Q/app/node_modules":/bench/node_modules:ro -v "$dir":/out \
      "${envs[@]}" -e AGENTS="$agents" $PW sh -c "$wrap" >/dev/null
  fi
  local deadline=$(( $(date +%s) + 300 ))
  while [ -n "$(docker ps -q --filter name=bench-agent)" ] && [ "$(date +%s)" -lt $deadline ] && [ ! -f "$dir/ABORT" ]; do sleep 1; done
  docker kill $(docker ps -q --filter name=bench-agent) >/dev/null 2>&1
  local t1; t1=$(date +%s.%N)
  touch "$dir/STOP"; wait $sp
  local disk_kb; disk_kb=$(du -sk "$dir" | cut -f1)
  printf '{"run":"%s","mode":"%s","agents":%s,"headed":%s,"capture":"%s","iter":%s,"t0":%s,"wall_s":%s,"out_disk_kb":%s,"abort":"%s"}\n' \
    "$name" "$mode" "$agents" "$headed" "$capture" "${ITER:-2}" "$t0" "$(echo "$t1 - $t0" | bc)" "$disk_kb" "$(cat "$dir/ABORT" 2>/dev/null)" > "$dir/meta.json"
  cat "$dir/meta.json"
  rm -rf "$dir/shots" "$dir/video"   # keep sizes (out_disk_kb), drop the media
  [ ! -f "$dir/ABORT" ]
}

ladder() { local mode=$1 headed=$2 capture=$3 n; shift 3
  for n in "$@"; do run "$mode-h$headed-$capture-$n" "$mode" "$n" "$headed" "$capture" || break; done
}

docker network inspect $NET >/dev/null 2>&1 || docker network create $NET >/dev/null
docker rm -f bench-testapp >/dev/null 2>&1
docker run -d --name bench-testapp --network $NET --memory 512m -v "$Q/bench2-src":/bench:ro $PW node /bench/testapp.js >/dev/null
sleep 2

case $1 in
  matrix)
    DUMP=1 ITER=1 run dump-steps contexts 1 0 none
    ladder contexts 0 stream 1 5 10 13 20 30
    ;;
  resume)
    ladder contexts 0 stream 20 30
    ladder processes 0 stream 1 5 10 13 20 30
    ladder containers 0 stream 1 5 10 13 20 30
    run contexts-h1-stream-10 contexts 10 1 stream
    run processes-h1-stream-10 processes 10 1 stream
    run containers-h1-stream-10 containers 10 1 stream
    run contexts-h0-none-10 contexts 10 0 none
    run contexts-h0-video-10 contexts 10 0 video
    run processes-h0-video-10 processes 10 0 video
    run containers-h0-video-10 containers 10 0 video
    ;;
  *) run "$@" ;;
esac
docker rm -f bench-testapp >/dev/null 2>&1
echo MATRIX_DONE
