#!/usr/bin/env bash
export KUBECONFIG="$HOME/projects/ai-self-service/.build/kubeconfig"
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
