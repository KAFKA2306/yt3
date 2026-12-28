#!/usr/bin/env bash
# Runs a list of GPU jobs back to back under one run_with_gpu_exclusive.sh
# session, so local-llm.service is stopped and restored once for the whole batch.
#
#   scripts/run_with_gpu_exclusive.sh scripts/gpu_job_queue.sh jobs.txt
#
# jobs.txt holds one shell command per line; blank lines and lines starting
# with '#' are skipped. A failing job does not stop the queue; the exit status
# is non-zero when any job failed.
set -uo pipefail

if (($# != 1)); then
  echo "usage: gpu_job_queue.sh <jobs-file>" >&2
  exit 2
fi
jobs_file="$1"
if [[ ! -f "$jobs_file" ]]; then
  echo "jobs file not found: $jobs_file" >&2
  exit 2
fi

total=0
failed=0
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
  total=$((total + 1))
  echo "[gpu-queue] job $total start: $line" >&2
  started="$(date +%s)"
  bash -c "$line"
  rc=$?
  echo "[gpu-queue] job $total exit=$rc elapsed=$(($(date +%s) - started))s" >&2
  if ((rc != 0)); then failed=$((failed + 1)); fi
done < "$jobs_file"

echo "[gpu-queue] jobs=$total failed=$failed" >&2
((failed == 0))
