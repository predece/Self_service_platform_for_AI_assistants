#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lab-env.sh
name=${1:?Pass the AIWorkload name}
wanted_status=${2:-True}
wanted_reason=${3:-RolloutComplete}
timeout_seconds=${4:-600}
deadline=$((SECONDS + timeout_seconds))
while (( SECONDS < deadline )); do
  if data=$(kubectl -n team-a get aiworkload "$name" -o json); then
    if jq -e --arg status "$wanted_status" --arg reason "$wanted_reason" \
      '.metadata.generation as $g | any(.status.conditions[]?;
       .type == "Ready" and .observedGeneration == $g and
       .status == $status and .reason == $reason)' <<<"$data" >/dev/null; then
      jq '{generation:.metadata.generation,conditions:.status.conditions}' <<<"$data"
      exit 0
    fi
  fi
  sleep 2
done
echo "Timed out waiting for $name: $wanted_status / $wanted_reason at current generation" >&2
kubectl -n team-a get aiworkload "$name" -o yaml
exit 1
