#!/usr/bin/env bash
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

# Taskfile entry points also wrap GPU preparation commands. A systemd service
# may already have entered this wrapper, so nested calls reuse its lock and
# admission decision instead of opening a second flock and deadlocking.
if [[ "${YT3_GPU_LOCK_HELD:-0}" == 1 ]]; then
  exec "$@"
fi

dry_run=0
if [[ "${YT3_GPU_GATE_DRY_RUN:-0}" == 1 ]]; then
  dry_run=1
fi

lock_path="$HOME/.cache/yt3-gpu.lock"
mkdir -p "$(dirname "$lock_path")"
exec 9>"$lock_path"
/usr/bin/flock 9 || {
  echo "Could not acquire the YT3 GPU lock" >&2
  exit 1
}
export YT3_GPU_LOCK_HELD=1

child_pid=""

state() {
  /usr/bin/systemctl --user show local-llm.service --property=ActiveState --value
}

stop_local_llm() {
  local current="$1"
  case "$current" in
    inactive) return 0 ;;
    failed)
      /usr/bin/systemctl --user reset-failed local-llm.service || return 1
      [[ "$(state)" == inactive ]]
      return
      ;;
    active|activating|reloading|deactivating)
      /usr/bin/systemctl --user stop local-llm.service || return 1
      ;;
    *)
      echo "Cannot safely determine local-llm.service state: $current" >&2
      return 1
      ;;
  esac
  for _ in $(seq 1 60); do
    current="$(state)" || return 1
    if [[ "$current" == inactive ]]; then
      return 0
    fi
    if [[ "$current" == failed ]]; then
      /usr/bin/systemctl --user reset-failed local-llm.service || return 1
      [[ "$(state)" == inactive ]] || return 1
      return 0
    fi
    sleep 1
  done
  echo "Timed out stopping local-llm.service (state=$current)" >&2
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

log_admission_refusal() {
  local log_path="$1"
  local timestamp process_output query_status=0 pid process_name extra
  timestamp="$(date -u --iso-8601=seconds)"
  process_output="$(/usr/lib/wsl/lib/nvidia-smi --query-compute-apps=pid,process_name --format=csv,noheader,nounits 2>/dev/null)" || query_status=$?

  if ((query_status != 0)); then
    process_output="unavailable,unavailable"
  elif [[ -z "$process_output" ]]; then
    process_output="none,none"
  fi

  while IFS=',' read -r pid process_name extra; do
    pid="${pid//[[:space:]]/}"
    if [[ "$pid" == "none" || "$pid" == "unavailable" ]]; then
      process_name="$pid"
    elif [[ ! "$pid" =~ ^[0-9]+$ ]]; then
      pid="unavailable"
      process_name="unavailable"
    else
      process_name="${process_name#"${process_name%%[![:space:]]*}"}"
      process_name="${process_name%"${process_name##*[![:space:]]}"}"
      process_name="${process_name##*/}"
      process_name="${process_name//[!A-Za-z0-9._-]/_}"
      [[ -n "$process_name" ]] || process_name="unknown"
    fi
    printf 'timestamp=%s used_mib=%s free_mib=%s total_mib=%s required_mib=%s compute_pid=%s process_basename=%s\n' \
      "$timestamp" "$used" "$free" "$total" "$threshold" "$pid" "$process_name" |
      tee -a "$log_path" >&2
  done <<< "$process_output"
}

cleanup() {
  local status=$?
  trap - EXIT TERM INT
  if [[ -n "$child_pid" ]]; then
    kill -TERM "$child_pid" 2>/dev/null || true
    wait "$child_pid" 2>/dev/null || true
  fi
  if ((dry_run == 0)); then
    local current
    current="$(state 2>/dev/null || echo unknown)"
    if [[ "$current" != inactive ]]; then
      if ! stop_local_llm "$current"; then
        echo "Could not leave local-llm.service inactive on exit" >&2
        ((status == 0)) && status=1
      fi
    fi
  fi
  exit "$status"
}

on_signal() {
  local status="$1"
  if [[ -n "$child_pid" ]]; then kill -TERM "$child_pid" 2>/dev/null || true; fi
  exit "$status"
}
trap cleanup EXIT
trap 'on_signal 143' TERM
trap 'on_signal 130' INT

current_state="$(state)"
if ((dry_run == 0)); then
  stop_local_llm "$current_state"
else
  echo "GPU admission dry-run: local-llm.service=$current_state; no service or workload state changed"
fi

gpu_state="$(show_gpu_state)" || {
  show_processes
  exit 1
}
read -r total used free <<< "$gpu_state"
if ((free < threshold)); then
  if [[ -n "${YT3_GPU_ADMISSION_LOG:-}" ]]; then
    log_admission_refusal "$YT3_GPU_ADMISSION_LOG"
  else
    echo "GPU admission refused: used=${used} MiB free=${free} MiB total=${total} MiB required_free=${threshold} MiB" >&2
    show_processes
  fi
  exit 1
fi
echo "GPU admission passed: used=${used} MiB free=${free} MiB total=${total} MiB required_free=${threshold} MiB"

if ((dry_run == 1)); then exit 0; fi

"$@" &
child_pid=$!
wait "$child_pid"
status=$?
child_pid=""
exit "$status"
