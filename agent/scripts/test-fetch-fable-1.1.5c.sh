#!/usr/bin/env bash
# Published compatibility fixture. No mutable branch or latest URL.
set -euo pipefail
out=${1:?path to the isolated test assets}
mkdir -p "$out"
base=https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v1.1.5c
for file in SHA256SUMS install-fable-agent.sh fable-cfsm-agent-linux-amd64; do
  curl -fsSL --proto =https --proto-redir =https --retry 2 --max-time 90 "$base/$file" -o "$out/$file"
done
(
  cd "$out"
  sha256sum -c --ignore-missing SHA256SUMS
  printf '%s\n' \
    '1e9272d38735aabb392c122a51025cc1c36f59e4e8d2bb85be21c03bc8137df6  install-fable-agent.sh' \
    '0d47b0a9d185d8f3edd067ca705e2ac4c5de2307b280c5c7b30273e46ef80169  fable-cfsm-agent-linux-amd64' | sha256sum -c -
)
