# Fable Agent 1.1.5c

This directory contains the Agent, derived from
[huilang-me/cfsm-agent v1.1.5](https://github.com/huilang-me/cfsm-agent/tree/25ca85e),
under its original MIT license. The vendored upstream README describes the
upstream distribution; use this guide for Fable binaries and installation.

## Release and installation

The [Agent release](https://github.com/trizomx/Fable-Dog-Monitor/releases/tag/agent-v1.1.5c)
publishes the [installer](https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v1.1.5c/install-fable-agent.sh),
[SHA256SUMS](https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v1.1.5c/SHA256SUMS),
an architecture index, and executables for Linux x86-64 and arm64.
Review the installer, then run `sudo bash install-fable-agent.sh` to open
the menu, or use the dashboard's generated command. The installer verifies
the architecture's SHA-256. It supports systemd or Alpine/OpenRC and requires bash, curl, sha256sum and
flock. On Alpine: `apk add --no-cache bash ca-certificates curl coreutils flock`. If switching an existing node, stop its old Agent first to avoid
reporting twice for that node. Windows, macOS, Docker, non-systemd systems other than Alpine/OpenRC, and
unsupported architectures use the original upstream option.

The separate `fable-cfsm-agent` service does not alter an upstream installation.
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
