#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 3 ]]; then
  echo 'Usage: run-audit.sh <isolated AgentOS checkout> <exact OpenClaw package root> <empty output dir> [full|remaining|sustained|soak|idle|short|ui|startup|ollama|profile|smoke|owner|matrix]' >&2
  exit 2
fi

audit_script_dir="$(cd "$(dirname "$0")" && pwd)"
audit_repo="$(cd "$1" && pwd)"
audit_package="$(cd "$2" && pwd)"
mkdir -p "$3"
audit_output="$(cd "$3" && pwd)"
audit_lane="${4:-full}"
cd "$audit_repo"

export AGENTOS_AUDIT_REPO="$audit_repo"
export AGENTOS_AUDIT_OPENCLAW="$audit_package"
export AGENTOS_AUDIT_OUTPUT="$audit_output"
export NEXT_TELEMETRY_DISABLED=1

if [[ ! -f .next/BUILD_ID ]]; then
  pnpm install --frozen-lockfile
  pnpm build > "$audit_output/build.log" 2>&1
fi

run_lane() {
  local lane="$1"
  if [[ "$lane" == startup && ! -f packages/agentos/bundle/server.js ]]; then
    node packages/agentos/scripts/prepare-bundle.mjs > "$audit_output/package-bundle.log" 2>&1 || return
  fi
  node -r ./tests/register-paths.cjs -r jiti/register.js "$audit_script_dir/runner.cjs" "$lane"
}

case "$audit_lane" in
  full)
    failures=0
    for lane in smoke sustained short ui startup profile owner ollama; do
      if ! run_lane "$lane"; then echo "Lane failed: $lane" >&2; failures=$((failures + 1)); fi
    done
    exit "$((failures > 0))"
    ;;
  remaining)
    failures=0
    for lane in short ui startup profile owner ollama; do
      if ! run_lane "$lane"; then echo "Lane failed: $lane" >&2; failures=$((failures + 1)); fi
    done
    exit "$((failures > 0))"
    ;;
  *)
    run_lane "$audit_lane"
    ;;
esac
