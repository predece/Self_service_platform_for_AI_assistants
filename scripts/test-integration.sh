#!/usr/bin/env bash
# Real published component schemas, separate envtest API server; no live cluster.
set -euo pipefail
project_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$project_root"
mkdir -p .build
run_dir=$(mktemp -d "$project_root/.build/schemas.XXXXXXXX")
trap 'rm -rf -- "$run_dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
helm template eg oci://docker.io/envoyproxy/gateway-helm --version v1.10.0 \
  --namespace envoy-gateway-system --include-crds > "$run_dir/eg.yaml"
helm template aieg-crd oci://docker.io/envoyproxy/ai-gateway-crds-helm --version v1.3.0 \
  --namespace envoy-ai-gateway-system > "$run_dir/ai.yaml"
EXTERNAL_CRD_DIRECTORY="$run_dir" go test ./internal/controller -count=1 -cover
