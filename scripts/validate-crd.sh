#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$script_dir/lab-env.sh"
cd "$script_dir/.."
base=$(kubectl create --dry-run=client -f config/samples/ai_v1alpha1_aiworkload.yaml -o json)
valid() {
  jq "$1" <<<"$base" | kubectl create --validate=false --dry-run=server -f - >/dev/null
  echo "Accepted: $1"
}
invalid() {
  local output
  if output=$(jq "$1" <<<"$base" | kubectl create --validate=false --dry-run=server -f - 2>&1); then
    echo "ERROR: unexpectedly accepted $1" >&2
    exit 1
  fi
  if ! [[ "$output" =~ [Ii]nvalid|[Uu]nsupported|[Rr]equired ]]; then
    echo "$output" >&2
    echo 'Failure was not recognized as schema validation; check connection and RBAC' >&2
    exit 1
  fi
  echo "Rejected: $1"
}
valid '.'
valid '.spec.replicas = 0'
valid '.spec.resources.requests.cpu = "0.5" | .spec.resources.requests.memory = "0.5Gi"'
valid '.spec.resources.requests.memory = "500M"'
valid '.spec.resources.requests.memory = "5e8"'
valid '.metadata.name = ("a" * 63)'
valid '.spec.modelName = "smollm2:360m-instruct-q4_0"'
valid '.spec.modelName = "smollm2:135m-instruct-q4_0"'
invalid '.spec.replicas = -1'
invalid '.spec.replicas = 1.5'
invalid 'del(.spec.replicas)'
invalid '.metadata.name = "bad.name"'
invalid '.metadata.name = "1bad"'
invalid '.metadata.name = ("a" * 64)'
invalid '.spec.modelName = "unknown"'
invalid 'del(.spec.resources.requests.cpu)'
invalid '.spec.resources.requests.cpu = "0"'
invalid '.spec.resources.requests.cpu = "0.0001"'
invalid '.spec.resources.requests.cpu = "3"'
invalid '.spec.resources.requests.memory = "-1Gi"'
invalid '.spec.resources.requests.memory = "512MB"'
invalid '.spec.resources.requests.memory = "0.1"'
invalid '.spec.resources.requests["ephemeral-storage"] = "1Gi"'
echo 'CRD server dry-run checks passed; no AIWorkload was stored'
