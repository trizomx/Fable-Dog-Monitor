#!/usr/bin/env bash
# Build the tagged GitHub Release assets; does not publish.
set -euo pipefail
cd "$(dirname -- "$0")/.."
version=$(<VERSION)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+[e-z]$ ]] || { echo 'Invalid agent/VERSION' >&2; exit 1; }
out="${1:-dist/fable-linux}"
mkdir -p -- "$out"
out=$(cd "$out" && pwd)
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
scripts/build-fable-script-release.sh "$out"
script_version=$(<SCRIPT_VERSION)
[[ "$script_version" == "$version" ]] || { echo 'Combined Agent release requires matching script & Agent versions.' >&2; exit 1; }
cp LICENSE "$out/agent-LICENSE.txt"
printf '%s\n' schema=1 \
  "script_version=$script_version" "script_tag=agent-v$version" "script_sha256=$(hash "$out/fable-dog-agent.sh")" \
  "agent_version=$version" "agent_tag=agent-v$version" \
  "agent_amd64_sha256=$(hash "$out/fable-dog-agent-linux-amd64")" "agent_arm64_sha256=$(hash "$out/fable-dog-agent-linux-arm64")" \
  > "$out/agent-channel.txt"
(
  cd "$out"
  sha256sum agent-channel.txt agent-index.json agent-LICENSE.txt fable-dog-agent-linux-{amd64,arm64} fable-dog-agent.sh > SHA256SUMS
)
