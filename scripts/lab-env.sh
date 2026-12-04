#!/usr/bin/env bash
# BASH_SOURCE works both when executed and when sourced from another directory.
lab_project_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
export KUBECONFIG="${LAB_KUBECONFIG:-${KUBECONFIG:-$lab_project_root/.build/kubeconfig}}"
# Resolve explicit relative overrides once, before callers change directory.
if [[ "$KUBECONFIG" != /* ]]; then
  export KUBECONFIG="$PWD/$KUBECONFIG"
fi
unset lab_project_root
lab_guard() {
  local context
  if [[ ! -f "$KUBECONFIG" ]]; then
    echo "Kubeconfig not found: $KUBECONFIG" >&2
    return 1
  fi
  context=$(kubectl config current-context) || return 1
  if [[ "$context" != kind-ai-workload-lab ]]; then
    echo "STOP: expected kind-ai-workload-lab, got $context" >&2
    return 1
  fi
}
lab_guard
