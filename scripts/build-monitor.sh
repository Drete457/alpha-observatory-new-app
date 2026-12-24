#!/usr/bin/env bash
# Run a build (any command) while printing live resource usage:
# elapsed time, RAM of the whole process tree, system used/available RAM, swap,
# CPU% and the number of live processes, then a peak summary on exit.
#
# stdout/stderr of the build are passed through UNTOUCHED, so Next.js still renders
# its own progress/spinner (it disables them when stdout is not a TTY). Status goes to
# stderr. On a TTY the status line is overwritten in place (no log spam); when the
# output is redirected/piped, one line per sample is emitted instead.
#
# Usage:
#   bash scripts/build-monitor.sh pnpm build
#   bash scripts/build-monitor.sh --interval 2 --log build.log pnpm build --profile
#
# Options:
#   -i, --interval N   sampling period in seconds (default 1)
#   -l, --log FILE     also append a timestamped sample log (CSV) to FILE
#       --profile      after the build, print /usr/bin/time -v peak RSS (if available)
#       --heap-mb N    V8 old-space cap for the build (default: auto, see below)
#   -q, --quiet        only print the final summary
#
# Low-memory hosts: on <=1.5 GB RAM Node auto-derives --max-old-space-size from
# PHYSICAL memory (~half of it), and swap does NOT raise that V8 heap ceiling — so
# the build can die with "FATAL ERROR: ... JavaScript heap out of memory" while
# RSS/swap still look fine. On such hosts this wrapper sets a 1024 MB cap (or the
# --heap-mb value) so the build may exceed physical RAM and lean on swap instead.
set -uo pipefail

INTERVAL=1
LOGFILE=''
TIMEV=0
QUIET=0
HEAP_MB=''
while [ $# -gt 0 ]; do
  case "$1" in
    -i | --interval)
      INTERVAL="${2:-1}"
      shift 2
      ;;
    -l | --log)
      LOGFILE="${2:-}"
      shift 2
      ;;
    --profile)
      TIMEV=1
      shift
      ;;
    --heap-mb)
      HEAP_MB="${2:-}"
      shift 2
      ;;
    -q | --quiet)
      QUIET=1
      shift
      ;;
    --)
      shift
      break
      ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || {
  printf 'usage: %s [options] <command> [args...]\n' "$0" >&2
  exit 2
}

# Auto V8 heap cap for low-memory hosts (before spawning the child).
if [ -z "$HEAP_MB" ]; then
  MEM_TOTAL_MB="$(awk '/^MemTotal:/ { print int($2 / 1024); exit }' /proc/meminfo 2>/dev/null || echo 0)"
  [ -n "$MEM_TOTAL_MB" ] || MEM_TOTAL_MB=0
  if [ "$MEM_TOTAL_MB" -gt 0 ] && [ "$MEM_TOTAL_MB" -le 1536 ]; then
    HEAP_MB=1024
    printf '\033[1;34m[build-monitor]\033[0m low-memory host (%d MB RAM): capping V8 heap to %d MB — swap MUST be enabled or the OS OOM-kills the build\n' "$MEM_TOTAL_MB" "$HEAP_MB" >&2
  fi
fi
if [ -n "$HEAP_MB" ]; then
  case "${NODE_OPTIONS:-}" in
    *--max-old-space-size*) : ;; # user already set a cap — respect it
    *) NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=${HEAP_MB}" ;;
  esac
fi
export NODE_OPTIONS

KB_PER_MB=1024

# Total RSS (kB) of the process subtree rooted at $1 (pid), via ps + awk BFS.
tree_rss_kb() {
  ps -eo pid=,ppid=,rss= --no-headers 2>/dev/null |
    awk -v root="$1" '
      { parent[$1] = $2; rss[$1] = $3; kids[$2] = kids[$2] " " $1 }
      END {
        n = 1; stack[1] = root; total = 0; count = 0
        while (n > 0) {
          id = stack[n--]
          if (id in rss) {
            total += rss[id]; count++
            m = split(kids[id], k, " ")
            for (i = 1; i <= m; i++) if (k[i] != "") stack[++n] = k[i]
          }
        }
        printf "%d %d\n", total, count
      }'
}

meminfo_kb() { # $1 = /proc/meminfo key
  awk -v key="$1" '$1 ~ "^"key":" { print $2; exit }' /proc/meminfo 2>/dev/null || echo 0
}

# cpu jiffies of the subtree -> percent between two samples
tree_jiffies() {
  ps -eo pid=,ppid=,times= --no-headers 2>/dev/null |
    awk -v root="$1" '
      { parent[$1] = $2; t[$1] = $3; kids[$2] = kids[$2] " " $1 }
      END {
        n = 1; stack[1] = root; total = 0
        while (n > 0) {
          id = stack[n--]
          if (id in t) {
            total += t[id]
            m = split(kids[id], k, " ")
            for (i = 1; i <= m; i++) if (k[i] != "") stack[++n] = k[i]
          }
        }
        print total
      }'
}

IS_TTY=0
[ -t 2 ] && IS_TTY=1
[ "$QUIET" = 1 ] && IS_TTY=0

if [ -n "$LOGFILE" ]; then
  [ -f "$LOGFILE" ] || printf 'elapsed_s,tree_rss_mb,sys_used_mb,sys_avail_mb,swap_used_mb,procs\n' >"$LOGFILE"
fi

printf '\033[1;34m[build-monitor]\033[0m watching: %s\n' "$*" >&2

if [ "$TIMEV" = 1 ] && [ -x /usr/bin/time ]; then
  /usr/bin/time -v "$@" 2>/tmp/build-monitor.timev &
else
  "$@" &
fi
CHILD=$!

START=$(date +%s)
PEAK_TREE=0
PEAK_SYS_USED=0
PEAK_SWAP=0
LAST_JIFF=$(tree_jiffies "$CHILD")
HZ=$(getconf CLK_TCK 2>/dev/null || echo 100)

emit() { # emit <elapsed> <tree_kb> <procs> <cpu_pct>
  local el="$1" tree_kb="$2" procs="$3" cpu="$4"
  local total used avail swap_total swap_free swap_used tree_mb
  total=$(meminfo_kb MemTotal)
  avail=$(meminfo_kb MemAvailable)
  [ -n "$avail" ] || avail=0
  swap_total=$(meminfo_kb SwapTotal)
  swap_free=$(meminfo_kb SwapFree)
  used=$((total - avail))
  swap_used=$((swap_total - swap_free))
  tree_mb=$((tree_kb / KB_PER_MB))
  [ "$used" -lt 0 ] && used=0
  [ "$swap_used" -lt 0 ] && swap_used=0
  [ "$tree_mb" -gt "$PEAK_TREE" ] && PEAK_TREE=$tree_mb
  [ "$used" -gt "$PEAK_SYS_USED" ] && PEAK_SYS_USED=$used
  [ "$swap_used" -gt "$PEAK_SWAP" ] && PEAK_SWAP=$swap_used

  if [ "$IS_TTY" = 1 ]; then
    printf '\r\033[2m[%4ds]\033[0m RAM build-tree \033[1m%5d MB\033[0m · host used %5d/%5d MB · swap %4d MB · cpu %3.0f%% · %3d procs \033[K' \
      "$el" "$tree_mb" "$((used / KB_PER_MB))" "$((total / KB_PER_MB))" "$((swap_used / KB_PER_MB))" "$cpu" "$procs" >&2
  else
    printf '[build-monitor] +%4ds  tree=%5d MB  host_used=%5d/%5d MB  swap=%4d MB  cpu=%.0f%%  procs=%d\n' \
      "$el" "$tree_mb" "$((used / KB_PER_MB))" "$((total / KB_PER_MB))" "$((swap_used / KB_PER_MB))" "$cpu" "$procs" >&2
  fi
  [ -n "$LOGFILE" ] &&
    printf '%d,%d,%d,%d,%d,%d\n' "$el" "$tree_mb" "$((used / KB_PER_MB))" "$((avail / KB_PER_MB))" "$((swap_used / KB_PER_MB))" "$procs" >>"$LOGFILE"
}

while kill -0 "$CHILD" 2>/dev/null; do
  sleep "$INTERVAL"
  kill -0 "$CHILD" 2>/dev/null || break
  read -r tree_kb procs <<<"$(tree_rss_kb "$CHILD")"
  now_jiff=$(tree_jiffies "$CHILD")
  cpu=$(awk -v a="$now_jiff" -v b="$LAST_JIFF" -v hz="$HZ" -v iv="$INTERVAL" \
    'BEGIN { d = a - b; if (d < 0) d = 0; printf "%.1f", (d / hz / iv) * 100 }')
  LAST_JIFF=$now_jiff
  emit "$(( $(date +%s) - START ))" "${tree_kb:-0}" "${procs:-0}" "$cpu"
done

wait "$CHILD"
STATUS=$?
ELAPSED=$(( $(date +%s) - START ))
[ "$IS_TTY" = 1 ] && printf '\r\033[K' >&2

if [ "$TIMEV" = 1 ] && [ -x /usr/bin/time ] && [ -f /tmp/build-monitor.timev ]; then
  PEAKV=$(awk -F: '/Maximum resident set size/ { gsub(/ /, "", $2); print $2 }' /tmp/build-monitor.timev)
  [ -n "${PEAKV:-}" ] && [ "$PEAKV" -gt $((PEAK_TREE * KB_PER_MB)) ] &&
    PEAK_TREE=$((PEAKV / KB_PER_MB))
fi

printf '\033[1;34m[build-monitor]\033[0m finished in %ds (exit %s)\n' "$ELAPSED" "$STATUS" >&2
printf '  peak build process-tree RSS : %d MB\n' "$PEAK_TREE" >&2
printf '  peak host RAM used          : %d MB\n' "$((PEAK_SYS_USED / KB_PER_MB))" >&2
printf '  peak swap used              : %d MB\n' "$((PEAK_SWAP / KB_PER_MB))" >&2
[ -n "$LOGFILE" ] && printf '  sample log                  : %s\n' "$LOGFILE" >&2
free -m 2>/dev/null | awk 'NR==1{next} /^(-|Mem|Swap)/{print "  now: " $0}' >&2
exit "$STATUS"
