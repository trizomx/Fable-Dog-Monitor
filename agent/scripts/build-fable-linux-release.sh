#!/usr/bin/env bash
# Build the tagged GitHub Release assets; does not publish.
set -euo pipefail
cd "$(dirname -- "$0")/.."
version=$(<VERSION)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+d$ ]] || { echo 'Invalid agent/VERSION' >&2; exit 1; }
out="${1:-dist/fable-linux}"
mkdir -p -- "$out"
for arch in amd64 arm64; do
  GOOS=linux GOARCH="$arch" CGO_ENABLED=0 go build -trimpath -buildvcs=false \
    -ldflags="-s -w -X main.version=$version" -o "$out/fable-dog-agent-linux-$arch" ./cmd/cf-probe
done
hash(){ sha256sum "$1" | awk '{print $1}'; }
jq -n --arg version "$version" \
  --arg tag "agent-v$version" \
  --arg amd64 "$(hash "$out/fable-dog-agent-linux-amd64")" \
  --arg arm64 "$(hash "$out/fable-dog-agent-linux-arm64")" \
  '{schema:1,version:$version,tag:$tag,assets:{amd64:{file:"fable-dog-agent-linux-amd64",sha256:$amd64},arm64:{file:"fable-dog-agent-linux-arm64",sha256:$arm64}}}' \
  > "$out/agent-index.json"
sed "s/__FABLE_AGENT_RELEASE_VERSION__/$version/g" scripts/fable-agent-menu.sh > "$out/install-fable-dog-agent.sh"
chmod 0755 "$out/install-fable-dog-agent.sh"
cp LICENSE "$out/agent-LICENSE.txt"
(
  cd "$out"
  sha256sum agent-index.json agent-LICENSE.txt fable-dog-agent-linux-{amd64,arm64} install-fable-dog-agent.sh > SHA256SUMS
)
