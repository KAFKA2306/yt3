#!/usr/bin/env bash
# GPU-exclusive wrapper: one shared lock, forced stop of local-llm.service,
# VRAM admission check, the wrapped command, then unconditional restore of
# local-llm.service and its watchdog timer (also on error, signal, or abort).
set -Eeuo pipefail

if (($# == 0)); then
  echo "run_with_gpu_exclusive.sh requires a command" >&2
  exit 2
fi

threshold="${YT3_MIN_FREE_VRAM_MIB:-9000}"
if [[ ! "$threshold" =~ ^[1-9][0-9]*$ ]]; then
  echo "YT3_MIN_FREE_VRAM_MIB must be a positive integer (got '$threshold')" >&2
  exit 2
fi

# Nested Taskfile wrappers reuse the outer lock and admission decision.
if [[ "${YT3_GPU_LOCK_HELD:-0}" == 1 ]]; then
  exec "$@"
fi

dry_run=0
if [[ "${YT3_GPU_GATE_DRY_RUN:-0}" == 1 ]]; then
  dry_run=1
fi

BACKEND_UNIT="local-llm.service"
WATCHDOG_TIMER="local-llm-watchdog.timer"
WATCHDOG_UNIT="local-llm-watchdog.service"
BACKEND_HEALTH_URL="http://127.0.0.1:18080/health"
GATEWAY_HEALTH_URL="http://127.0.0.1:8080/health"
# Grace periods only; nothing waits on queued LLM work.
TERM_GRACE_S=5
KILL_GRACE_S=10
CHILD_GRACE_S=15
RESTORE_WAIT_S="${YT3_LOCAL_LLM_RESTORE_WAIT_S:-180}"

lock_path="$HOME/.cache/yt3-gpu.lock"
mkdir -p "$(dirname "$lock_path")"
exec 9>"$lock_path"
/usr/bin/flock 9 || {
  echo "Could not acquire the YT3 GPU lock" >&2
  exit 1
}
export YT3_GPU_LOCK_HELD=1

child_pid=""
run_started="$(date +%s)"

ctl() {
  /usr/bin/systemctl --user "$@"
}

backend_state() {
  ctl show "$BACKEND_UNIT" --property=ActiveState --value
}

wait_backend_inactive() {
  local seconds="$1" current
  for _ in $(seq 1 "$seconds"); do
    current="$(backend_state 2>/dev/null || echo unknown)"
    if [[ "$current" == inactive || "$current" == failed ]]; then
      return 0
    fi
    sleep 1
  done
  [[ "$(backend_state 2>/dev/null || echo unknown)" == inactive || "$(backend_state 2>/dev/null || echo unknown)" == failed ]]
}

# Stops only the systemd unit and its cgroup. The unit is Restart=on-failure:
# a SIGKILL is a failure, so systemd schedules a respawn. Each attempt therefore
# re-issues a stop job, which cancels that pending restart.
force_stop_backend() {
  local attempt
  for attempt in 1 2 3 4 5; do
    if wait_backend_inactive 0; then
      return 0
    fi
    ctl stop --no-block "$BACKEND_UNIT" || true
    if wait_backend_inactive "$TERM_GRACE_S"; then
      return 0
    fi
    echo "local-llm.service still $(backend_state 2>/dev/null || echo unknown) after ${TERM_GRACE_S}s (attempt $attempt); SIGKILL to its cgroup" >&2
    ctl kill --signal=SIGKILL "$BACKEND_UNIT" || true
    sleep 2
  done
  if wait_backend_inactive "$KILL_GRACE_S"; then
    return 0
  fi
  echo "local-llm.service did not reach inactive (state=$(backend_state 2>/dev/null || echo unknown))" >&2
  return 1
}

show_gpu_state() {
  local output
  output="$(/usr/lib/wsl/lib/nvidia-smi --query-gpu=memory.total,memory.used,memory.free --format=csv,noheader,nounits 2>&1)" || {
    echo "Could not query GPU memory: $output" >&2
    return 1
  }
  local -a rows=()
  mapfile -t rows <<< "$output"
  if ((${#rows[@]} != 1)); then
    echo "Expected one GPU memory row, received ${#rows[@]}: $output" >&2
    return 1
  fi
  IFS=',' read -r gpu_total gpu_used gpu_free <<< "${rows[0]}"
  gpu_total="${gpu_total//[[:space:]]/}"
  gpu_used="${gpu_used//[[:space:]]/}"
  gpu_free="${gpu_free//[[:space:]]/}"
  if [[ ! "$gpu_total" =~ ^[0-9]+$ || ! "$gpu_used" =~ ^[0-9]+$ || ! "$gpu_free" =~ ^[0-9]+$ ]]; then
    echo "Invalid GPU memory row: ${rows[0]}" >&2
    return 1
  fi
  printf '%s %s %s\n' "$gpu_total" "$gpu_used" "$gpu_free"
}

show_processes() {
  local output
  output="$(/usr/lib/wsl/lib/nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader 2>&1)" || output="nvidia-smi process query failed: $output"
  if [[ -z "$output" ]]; then output="none"; fi
  echo "GPU compute processes: $output" >&2
}

# Host RAM (MiB) from /proc/meminfo: used = total - available.
ram_state() {
  awk '/^MemTotal:/ {t = $2} /^MemAvailable:/ {a = $2}
    END {printf "%d %d\n", (t - a) / 1024, a / 1024}' /proc/meminfo
}

# Resident set (MiB) of the local-llm main process; 0 when it is not running.
backend_rss_mib() {
  local pid
  pid="$(ctl show "$BACKEND_UNIT" --property=MainPID --value 2>/dev/null || echo 0)"
  if [[ ! "$pid" =~ ^[1-9][0-9]*$ ]]; then
    echo 0
    return
  fi
  awk '/^VmRSS:/ {printf "%d\n", $2 / 1024}' "/proc/$pid/status" 2>/dev/null || echo 0
}

# One measurement line per phase: GPU memory, host RAM, backend RSS, elapsed time.
log_state() {
  local phase="$1" gpu ram used_ram avail_ram rss
  gpu="$(show_gpu_state 2>/dev/null || echo "unknown")"
  ram="$(ram_state)"
  read -r used_ram avail_ram <<< "$ram"
  rss="$(backend_rss_mib)"
  echo "[gpu-exclusive] phase=${phase} gpu_total_used_free_mib=${gpu// /,} ram_used_mib=${used_ram} ram_available_mib=${avail_ram} backend_rss_mib=${rss} elapsed_s=$(($(date +%s) - run_started))" >&2
}

health_ok() {
  local url="$1" body
  body="$(curl -fsS -m 5 "$url" 2>/dev/null)" || return 1
  if [[ "$url" == "$BACKEND_HEALTH_URL" ]]; then
    jq -e '.status == "ok" and .slots == 2 and .max_seq == 131072 and .spec_enabled == true' <<< "$body" >/dev/null
  else
    jq -e '.status == "ok" and .queue_max_depth == 0' <<< "$body" >/dev/null
  fi
}

# Restores local-llm.service and its watchdog timer. Runs on every exit path.
restore_local_llm() {
  local rc=0 started
  started="$(date +%s)"
  ctl reset-failed "$BACKEND_UNIT" 2>/dev/null || true
  ctl start "$BACKEND_UNIT" || rc=1
  ctl start "$WATCHDOG_TIMER" || rc=1
  local waited=0
  until health_ok "$BACKEND_HEALTH_URL"; do
    if ((waited >= RESTORE_WAIT_S)); then
      echo "local-llm restore: backend health not ok after ${RESTORE_WAIT_S}s" >&2
      return 1
    fi
    sleep 2
    waited=$((waited + 2))
  done
  if ! health_ok "$GATEWAY_HEALTH_URL"; then
    echo "local-llm restore: gateway health (8080) not ok" >&2
    rc=1
  fi
  echo "local-llm restore: backend healthy in $(($(date +%s) - started))s rc=$rc" >&2
  log_state restored
  return "$rc"
}

stop_child() {
  [[ -n "$child_pid" ]] || return 0
  # The child runs in its own session, so the whole job tree gets the signal.
  kill -TERM -- "-$child_pid" 2>/dev/null || true
  for _ in $(seq 1 "$CHILD_GRACE_S"); do
    kill -0 "$child_pid" 2>/dev/null || break
    sleep 1
  done
  kill -KILL -- "-$child_pid" 2>/dev/null || true
  wait "$child_pid" 2>/dev/null || true
  child_pid=""
}

cleanup() {
  local status=$?
  trap - EXIT TERM INT HUP
  stop_child
  if ((dry_run == 0)); then
    restore_local_llm || {
      echo "Could not restore local-llm.service" >&2
      ((status == 0)) && status=1
    }
  fi
  exit "$status"
}

on_signal() {
  exit "$1"
}
trap cleanup EXIT
trap 'on_signal 143' TERM
trap 'on_signal 130' INT
trap 'on_signal 129' HUP

if ((dry_run == 0)); then
  # The watchdog can start the backend, so stop its timer and any running pass first.
  ctl stop "$WATCHDOG_TIMER" || true
  ctl stop "$WATCHDOG_UNIT" || true
  log_state before-stop
  force_stop_backend
  log_state stopped
else
  echo "GPU admission dry-run: no service or workload state changed"
fi

gpu_state="$(show_gpu_state)" || {
  show_processes
  exit 1
}
read -r total used free <<< "$gpu_state"
if ((free < threshold)); then
  echo "GPU admission refused: used=${used} MiB free=${free} MiB total=${total} MiB required_free=${threshold} MiB" >&2
  show_processes
  exit 1
fi
echo "GPU admission passed: used=${used} MiB free=${free} MiB total=${total} MiB required_free=${threshold} MiB"

if ((dry_run == 1)); then exit 0; fi

setsid "$@" &
child_pid=$!
set +e
wait "$child_pid"
status=$?
set -e
child_pid=""
exit "$status"
