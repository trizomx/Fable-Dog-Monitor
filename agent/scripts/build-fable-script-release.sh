#!/usr/bin/env bash
# Build the single management-script asset. No publication.
set -euo pipefail
out=${1:?absolute output directory}
[[ "$out" == /* ]] || { echo 'Provide an absolute output directory.' >&2; exit 1; }
cd "$(dirname -- "$0")/.."
version=$(<VERSION)
script_version=$(<SCRIPT_VERSION)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+[e-z]$ && "$script_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+[e-z]([.][0-9]+)*$ ]]
mkdir -p "$out"
sed -e "s/__FABLE_AGENT_RELEASE_VERSION__/$version/g" -e "s/__FABLE_AGENT_SCRIPT_VERSION__/$script_version/g" \
  scripts/fable-agent-menu.sh > "$out/fable-dog-agent.sh"
chmod 0755 "$out/fable-dog-agent.sh"
bash -n "$out/fable-dog-agent.sh"
