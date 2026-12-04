#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$script_dir/lab-env.sh"
source "$script_dir/ask-gateway.sh"
# Fixtures are created explicitly by the operator. Restore the primary even on failure.
restore() { kubectl -n team-a patch aiworkload chat-main --type=merge -p '{"spec":{"replicas":1}}' >/dev/null; }
trap restore EXIT
expect_model() {
  local model=$1
  for _ in $(seq 1 25); do
    if ask_gateway team-a/chat -f | jq -e --arg model "$model" \
      'select(.model == $model and (.choices[0].message.content | length > 0)) | {model,text:.choices[0].message.content}'; then
      return 0
    fi
    sleep 2
  done
  return 1
}
bash "$script_dir/wait-workload.sh" chat-main True RolloutComplete
bash "$script_dir/wait-workload.sh" chat-backup True RolloutComplete
expect_model smollm2:360m-instruct-q4_0
kubectl -n team-a patch aiworkload chat-main --type=merge -p '{"spec":{"replicas":0}}'
bash "$script_dir/wait-workload.sh" chat-main False ScaledDown 120
expect_model smollm2:135m-instruct-q4_0
restore
bash "$script_dir/wait-workload.sh" chat-main True RolloutComplete
expect_model smollm2:360m-instruct-q4_0
