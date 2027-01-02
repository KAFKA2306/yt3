#!/usr/bin/env bash
set -euo pipefail

config="${1:-config/export-preflight.json}"
repo_root="${YT3_EXPORT_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
if [[ ! -r "$config" ]]; then
  echo "export preflight: config not readable: $config" >&2
  exit 2
fi

failures=0
check() {
  if "$@"; then
    printf 'PASS %s\n' "$1"
  else
    printf 'FAIL %s\n' "$1" >&2
    failures=$((failures + 1))
  fi
}
is_executable() { [[ -x "$1" ]]; }
is_directory() { [[ -d "$1" ]]; }
is_symlink_target_alive() { [[ -x "$1" && -e "$1" ]]; }
is_file() { [[ -f "$1" ]]; }
port_listening() {
  local port="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -ltn "sport = :$port" | awk 'NR > 1 { found=1 } END { exit !found }'
  elif command -v curl >/dev/null 2>&1; then
    curl --silent --show-error --max-time 2 "http://127.0.0.1:$port/health" >/dev/null
  else
    return 1
  fi
}

mapfile -t gpu_scripts < <(jq -r '.gpu_scripts[]' "$config")
for script in "${gpu_scripts[@]}"; do check is_executable "$repo_root/$script"; done

chibi_root="$(jq -r '.chibi_voice_root' "$config")"
venv_python="$(jq -r '.venv_python' "$config")"
byosan_env="$(jq -r '.byosan_env_file' "$config")"
check is_directory "$chibi_root"
check is_symlink_target_alive "$repo_root/$venv_python"
check is_file "$byosan_env"

mapfile -t ports < <(jq -r '.local_llm_ports[]' "$config")
for port in "${ports[@]}"; do check port_listening "$port"; done

if ((failures)); then
  echo "export preflight: $failures prerequisite(s) failed" >&2
  exit 1
fi
echo "export preflight: all prerequisites passed"
