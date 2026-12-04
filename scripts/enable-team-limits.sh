#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$script_dir/lab-env.sh"
cd "$script_dir/.."
command -v helm >/dev/null
command -v node >/dev/null
# This overlay is for the lab release installed in FULL_STACK_CHECK.md.
helm status eg -n envoy-gateway-system >/dev/null
kubectl -n platform-system get gateway ai-gateway >/dev/null
export TEAM_KEYS_DIR="$PWD/.build/team-limits"
node scripts/team-token.mjs init
kubectl -n platform-system create configmap team-jwks --from-file=jwks="$TEAM_KEYS_DIR/jwks.json" \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f deploy/team-limits/redis.yaml
kubectl -n platform-system rollout status deployment/redis --timeout=180s
helm upgrade eg oci://docker.io/envoyproxy/gateway-helm --version v1.10.0 \
  --namespace envoy-gateway-system --reuse-values \
  -f deploy/team-limits/envoy-gateway-values.yaml --wait --timeout 5m
kubectl -n envoy-gateway-system rollout restart deployment/envoy-gateway
kubectl -n envoy-gateway-system rollout status deployment/envoy-gateway --timeout=180s
# Wait for the managed service before applying the enforcing policies.
kubectl -n envoy-gateway-system wait --for=create deployment/envoy-ratelimit --timeout=180s
kubectl -n envoy-gateway-system rollout status deployment/envoy-ratelimit --timeout=180s
kubectl apply -f deploy/team-limits/team-identity.yaml -f deploy/team-limits/team-token-limits.yaml
kubectl -n platform-system wait securitypolicy/team-identity backendtrafficpolicy/team-token-limits \
  --for='jsonpath={.status.ancestors[0].conditions[?(@.type=="Accepted")].status}=True' --timeout=90s
echo 'JWT and shared token budgets enabled on platform-system/ai-gateway.'
