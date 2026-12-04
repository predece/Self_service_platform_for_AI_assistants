#!/usr/bin/env bash
# Source this file for ask_gateway, or execute it with alias and curl options.
ask_gateway() {
  local alias_name=${1:?Pass namespace/publication}
  shift
  local auth=()
  [[ -z "${TEAM_TOKEN:-}" ]] || auth=(-H "Authorization: Bearer $TEAM_TOKEN")
  curl -sS --max-time 120 "${auth[@]}" "$@" "${GATEWAY_URL:-http://127.0.0.1:18081}/v1/chat/completions" \
    -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg model "$alias_name" '{model:$model,messages:[{role:"user",content:"Say hello."}],stream:false,max_tokens:16}')"
}
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  ask_gateway "$@"
fi
