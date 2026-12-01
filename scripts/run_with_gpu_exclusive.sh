#!/usr/bin/env bash
set -uo pipefail

if (($# == 0)); then
  echo "run_with_gpu_exclusive.sh requires a command" >&2
  exit 2
fi

lock_path="$HOME/.cache/yt3-gpu.lock"
mkdir -p "$(dirname "$lock_path")" || exit 1
exec 9>"$lock_path" || exit 1
/usr/bin/flock 9 || {
  echo "Could not acquire the YT3 GPU lock" >&2
  exit 1
}

local_llm_state="$(/usr/bin/systemctl --user show local-llm.service --property=ActiveState --value)" || {
  echo "Could not read local-llm.service state" >&2
  exit 1
}
local_llm_was_active=0
case "$local_llm_state" in
  active) local_llm_was_active=1 ;;
  inactive|failed) ;;
  *)
    echo "Refusing GPU job while local-llm.service state is $local_llm_state" >&2
    exit 1
    ;;
esac

child_pid=""
restore_local_llm() {
  local status=$?
  trap - EXIT TERM INT
  if ((local_llm_was_active)); then
    if ! /usr/bin/systemctl --user start local-llm.service; then
      echo "GPU job ended, but local-llm.service did not restart" >&2
      if ((status == 0)); then
        status=1
      fi
    fi
  fi
  exit "$status"
}
on_signal() {
  local status="$1"
  if [[ -n "$child_pid" ]]; then
    kill -TERM "$child_pid" 2>/dev/null || true
  fi
  exit "$status"
}
trap restore_local_llm EXIT
trap 'on_signal 143' TERM
trap 'on_signal 130' INT

if ((local_llm_was_active)); then
  if ! /usr/bin/systemctl --user stop local-llm.service; then
    echo "Could not stop local-llm.service before GPU job" >&2
    exit 1
  fi
fi

"$@" &
child_pid=$!
wait "$child_pid"
run_status=$?
child_pid=""
exit "$run_status"
