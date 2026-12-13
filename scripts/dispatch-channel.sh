#!/usr/bin/env bash
set -euo pipefail
repo="repos/${GITHUB_REPOSITORY:?}"
test "$(gh api "$repo/commits/main" --jq .sha)" = "${GITHUB_SHA:?}"
case "$1" in
  publish-agentos.yml) body='{"ref":"main"}' ;;
  openclaw-agentos-package-publish.yml|openclaw-agentos-skill-publish.yml)
    body='{"ref":"main","inputs":{"publish":true}}' ;;
  *) exit 2 ;;
esac
id=$(gh api -H 'X-GitHub-Api-Version: 2026-03-10' "$repo/actions/workflows/$1/dispatches" --input - --jq .workflow_run_id <<<"$body")
[[ "$id" =~ ^[0-9]+$ ]]
echo "https://github.com/$GITHUB_REPOSITORY/actions/runs/$id"
while true; do
  run=$(gh api "$repo/actions/runs/$id")
  jq -e --arg sha "$GITHUB_SHA" '.head_sha == $sha' <<<"$run" >/dev/null
  if jq -e '.status == "completed"' <<<"$run" >/dev/null; then
    jq -e '.conclusion == "success"' <<<"$run"
    break
  fi
  sleep 20
done
