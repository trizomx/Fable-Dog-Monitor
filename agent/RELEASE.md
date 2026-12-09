# Fable Dog Agent 1.1.5d

This directory contains the Agent, derived from
[huilang-me/cfsm-agent v1.1.5](https://github.com/huilang-me/cfsm-agent/tree/25ca85e),
under its original MIT license. The vendored upstream README describes the
upstream distribution; use this guide for Fable binaries and installation.

## Release and installation

The [Agent release](https://github.com/trizomx/Fable-Dog-Monitor/releases/tag/agent-v1.1.5d)
publishes the [installer](https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v1.1.5d/install-fable-dog-agent.sh),
[SHA256SUMS](https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v1.1.5d/SHA256SUMS),
an architecture index, and executables for Linux x86-64 and arm64.
Review the installer, then run `sudo bash install-fable-dog-agent.sh` to open
the menu, or use the dashboard's generated command. The installer verifies
the architecture's SHA-256. It supports systemd or Alpine/OpenRC and requires bash, curl, sha256sum and
flock. On Alpine: `apk add --no-cache bash ca-certificates curl coreutils flock`. If switching an existing node, stop its old Agent first to avoid
reporting twice for that node. Windows, macOS, Docker, non-systemd systems other than Alpine/OpenRC, and
unsupported architectures use the original upstream option.

The Fable Dog Agent executable and service are now named `fable-dog-agent`.
The installer recognizes the officially published 1.1.5c Fable service.
Run the new installer with `update` to migrate it manually. It stops the old
service before starting the new one, keeps its running and boot state, and
restores the previous installation if activation fails. It does not touch the
separate upstream CF Server Monitor service.
Ordinary uninstall leaves configuration and recordings under
`/var/lib/fable-cfsm-agent`. Agent updates are manual, using the corresponding
versioned installer. Historical recording defaults to `auto` (inactive until
enabled for that node in the backend). `--offline-history=on` enables it locally;
`off` overrides the backend.

## Maintenance

Build locally from the repository root with
`agent/scripts/build-fable-linux-release.sh /absolute/output/directory`.
Go, jq and sha256sum are required. The workflow triggers on a main push
changing `agent/VERSION` (or its workflow) and builds the triggering commit.
Publishing never overwrites the fixed tag or changes the latest Monitor release.
Switch the dashboard install link only after the pinned Agent assets are public.
