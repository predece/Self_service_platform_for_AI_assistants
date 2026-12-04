#!/usr/bin/env bash
# Every invocation owns a fresh cluster and a private kubeconfig, including on failure.
set -euo pipefail
project_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$project_root"
KIND=${KIND:-kind}
KUBECTL=${KUBECTL:-kubectl}
KIND_CLUSTER=${KIND_CLUSTER:-ai-self-service-test-e2e}
KIND_IMAGE=${KIND_IMAGE:-kindest/node:v1.34.2}
command -v "$KIND" >/dev/null
command -v "$KUBECTL" >/dev/null
mkdir -p .build
run_dir=$(mktemp -d "$project_root/.build/e2e.XXXXXXXX")
created=false
cleanup() {
  local result=$?
  trap - EXIT
  if [[ "$created" == true ]]; then
    "$KIND" delete cluster --name "$KIND_CLUSTER" || { [[ "$result" != 0 ]] || result=1; }
  fi
  rm -rf -- "$run_dir"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
clusters=$("$KIND" get clusters)
# Never install into or delete an existing cluster, even if its name was requested.
if grep -Fxq -- "$KIND_CLUSTER" <<<"$clusters"; then
  KIND_CLUSTER="${KIND_CLUSTER}-${run_dir##*.}"
  KIND_CLUSTER=${KIND_CLUSTER,,}
  if grep -Fxq -- "$KIND_CLUSTER" <<<"$clusters"; then
    echo "Refusing to reuse existing cluster: $KIND_CLUSTER" >&2
    exit 1
  fi
fi
export KIND KIND_CLUSTER
export KUBECONFIG="$run_dir/kubeconfig"
export KUBECTL_KUBERC=false
"$KIND" create cluster --name "$KIND_CLUSTER" --image "$KIND_IMAGE" --kubeconfig "$KUBECONFIG"
created=true
# Export from the explicitly named cluster even if kind's ambient context differs.
"$KIND" get kubeconfig --name "$KIND_CLUSTER" > "$KUBECONFIG"
chmod 600 "$KUBECONFIG"
context=$("$KUBECTL" config current-context)
[[ "$context" == "kind-$KIND_CLUSTER" ]] || { echo "Unexpected test context: $context" >&2; exit 1; }
export E2E_CLUSTER_OWNED=true
"$@"
