#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$script_dir/lab-env.sh"
source "$script_dir/ask-gateway.sh"
cd "$script_dir/.."
# The operator explicitly creates/removes fixtures. This script makes requests only.
token_a=$(node scripts/team-token.mjs token team-a)
token_b=$(node scripts/team-token.mjs token team-b)
expect_code() {
  local scenario=$1 expected=$2 token=$3 alias_name=$4 code
  shift 4
  code=$(TEAM_TOKEN="$token" ask_gateway "$alias_name" -o /dev/null -w '%{http_code}' "$@")
  if [[ "$code" != "$expected" ]]; then
    echo "[$scenario] Expected $expected for $alias_name, got $code" >&2
    return 1
  fi
  echo "[$scenario] $alias_name: $code"
}
# Warm both routes with the large budget. Retry handles asynchronous propagation.
for alias_name in team-a/qwen-stub team-a/limit-qwen; do
  TEAM_TOKEN="$token_b" ask_gateway "$alias_name" -f --retry 12 --retry-delay 2 --retry-all-errors \
    | jq -e '.model == "qwen2.5:0.5b" and .usage.total_tokens == 16'
done
expect_code missing-token 401 '' team-a/qwen-stub
expect_code malformed-token 401 invalid.jwt.signature team-a/qwen-stub
for scenario in bad-signature expired wrong-issuer; do
  expect_code "$scenario" 401 "$(node scripts/team-token.mjs test-token "$scenario")" team-a/qwen-stub
done
# Envoy's JWT filter maps JwtAudienceNotAllowed to 403; other JWT failures use 401.
# https://github.com/envoyproxy/envoy/blob/v1.40.2/source/extensions/filters/http/jwt_authn/filter.cc
expect_code wrong-audience 403 "$(node scripts/team-token.mjs test-token wrong-audience)" team-a/qwen-stub
for scenario in missing-team unknown-team; do
  expect_code "$scenario" 403 "$(node scripts/team-token.mjs test-token "$scenario")" team-a/qwen-stub -H 'x-ai-team: team-b'
done
# Authentication must succeed so this verifies alias routing, not JWT rejection.
expect_code unknown-alias 404 "$token_b" team-a/unknown-alias
next_window() {
  # Leave a five-second margin after the RLS minute boundary.
  local remaining=$((65 - $(date +%s) % 60))
  echo "Waiting ${remaining}s for a fresh minute budget..." >&2
  sleep "$remaining"
}
next_window
# A forged team header must be overwritten by the verified team-a claim.
TEAM_TOKEN="$token_a" ask_gateway team-a/qwen-stub -f -H 'x-ai-team: team-b' \
  | jq -e '.usage.total_tokens == 16'
# Allow the completed response's cost to reach Redis; do not send extra
# successful requests here, which could hide request-count (instead of token) limits.
sleep 2
expect_code exhausted-budget 429 "$token_a" team-a/qwen-stub
expect_code shared-budget 429 "$token_a" team-a/limit-qwen -H 'x-ai-team: team-b'
expect_code independent-team 200 "$token_b" team-a/limit-qwen
next_window
TEAM_TOKEN="$token_a" ask_gateway team-a/limit-qwen -f | jq -e '.usage.total_tokens == 16'
echo 'JWT, team membership, shared budgets, isolation and minute renewal passed.'
