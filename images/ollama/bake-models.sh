#!/usr/bin/env bash
set -euo pipefail
export OLLAMA_HOST=127.0.0.1:11434
ollama serve > /tmp/ollama-build.log 2>&1 &
server_pid=$!
cleanup() {
  kill "$server_pid" 2>/dev/null || true
  wait "$server_pid" 2>/dev/null || true
}
trap cleanup EXIT
ready=false
for attempt in $(seq 1 60); do
  if ollama list >/dev/null 2>&1; then
    ready=true
    break
  fi
  if ! kill -0 "$server_pid" 2>/dev/null; then
    cat /tmp/ollama-build.log
    exit 1
  fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  cat /tmp/ollama-build.log
  echo 'Ollama build server did not become ready' >&2
  exit 1
fi
if [[ $# -eq 0 ]]; then
  echo 'At least one model name is required' >&2
  exit 1
fi
for model in "$@"; do
  ollama pull "$model"
  ollama show "$model"
done
ollama list
