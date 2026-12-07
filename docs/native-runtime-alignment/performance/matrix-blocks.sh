#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd "$(dirname "$0")" && pwd)"
root="$1"
checkout="$2"
runtime="$3"
tag="${4:-pinned}"
run_arm() {
  local scenario="$1" destination="$2"
  mkdir -p "$destination"
  if [[ -e "$destination/matrix.ndjson" ]]; then
    echo "Choose a new matrix output directory: $destination" >&2
    return 1
  fi
  AGENTOS_AUDIT_SCENARIO="$scenario" bash "$script_dir/run-audit.sh" "$checkout" "$runtime" "$destination" matrix > "$destination/run.log" 2>&1
}
wait_after_load() {
  local destination="$1" deadline=$((SECONDS + 200))
  until test -s "$destination/checkpoints.ndjson" && rg -q '"name":"after-level-20"' "$destination/checkpoints.ndjson"; do
    if [[ -f "$destination/matrix.ndjson" ]] && rg -q '"kind":"cleanup"' "$destination/matrix.ndjson"; then
      return 1
    fi
    if (( SECONDS >= deadline )); then return 1; fi
    sleep 2
  done
}
for block in 1 2; do
  order=(standalone web-idle canvas)
  if (( block == 2 )); then order=(canvas web-idle standalone); fi
  block_jobs=()
  for scenario in "${order[@]}"; do
    destination="$root/runs/$tag-$block-$scenario"
    run_arm "$scenario" "$destination" &
    block_jobs+=("$!")
    if ! wait_after_load "$destination"; then
      echo "Active phase failed: $destination" >&2
      for job in "${block_jobs[@]}"; do wait "$job" || true; done
      exit 1
    fi
  done
  for job in "${block_jobs[@]}"; do wait "$job"; done
done
