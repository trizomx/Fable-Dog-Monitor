#!/usr/bin/env bash
# Exercise a generated installer in an isolated temporary filesystem. Nothing is
# installed into the host's systemd; curl can only read the local build assets.
set -euo pipefail
assets=$(realpath -- "${1:?pass the generated release directory}")
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture"/{mocks,run/systemd/system,run/lock,bin,units}
export MOCK_ROOT="$fixture" ASSETS="$assets"
export PATH="$fixture/mocks:$PATH"
cat > "$fixture/mocks/uname" <<'MOCK'
#!/bin/bash
case "$1" in
  -s) echo Linux ;;
  -m) echo "${MOCK_ARCH:-x86_64}" ;;
  *) exit 1 ;;
esac
MOCK
cat > "$fixture/mocks/id" <<'MOCK'
#!/bin/bash
test "$1" = -u && echo 0
MOCK
cat > "$fixture/mocks/systemctl" <<'MOCK'
#!/bin/bash
printf '%s\n' "$*" >> "$MOCK_ROOT/systemctl.log"
[[ -z "${MOCK_FAIL_ACTIVATION:-}" || "$1" != is-active ]]
MOCK
cat > "$fixture/mocks/curl" <<'MOCK'
#!/bin/bash
set -euo pipefail
while (($#)); do
  case "$1" in
    https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v*/*)
      url=$1; file=${1##*/};;
    -o) out=$2; shift;;
  esac
  shift
done
printf '%s\n' "$url" >> "$MOCK_ROOT/curl.log"
cp -- "$ASSETS/$file" "$out"
if [[ -n "${MOCK_CORRUPT_BINARY:-}" && "$file" == fable-cfsm-agent-linux-* ]]; then printf 'corrupted\n' >> "$out"; fi
MOCK
chmod +x "$fixture"/mocks/*
sed -e "s|/var/lib/fable-cfsm-agent|$fixture/state|g" \
    -e "s|/usr/local/bin/fable-cfsm-agent|$fixture/bin/fable-cfsm-agent|g" \
    -e "s|/etc/systemd/system/|$fixture/units/|g" \
    -e "s|/run/lock|$fixture/run/lock|g" \
    -e "s|/run/systemd/system|$fixture/run/systemd/system|g" \
    "$assets/install-fable-agent.sh" > "$fixture/installer"
go_install(){
  bash "$fixture/installer" install \
    --url=https://monitor.example/update \
    --server-id=3f04f54f-ded2-45bc-a400-d96a983ad995 \
    "--secret=secret ' quoted" '--user-agent=cfsm test(+)' --ping-source=192.0.2.1 "$@"
}
version=$(jq -er .version "$assets/agent-index.json")
if MOCK_ARCH=armv7l go_install; then echo 'unsupported arch unexpectedly installed' >&2; exit 1; fi
[[ ! -e "$fixture/state/agent.conf" ]]
if MOCK_CORRUPT_BINARY=1 go_install; then echo 'corrupt asset unexpectedly installed' >&2; exit 1; fi
[[ ! -e "$fixture/bin/fable-cfsm-agent" ]]
go_install
test "$("$fixture/bin/fable-cfsm-agent" version)" = "CF-Server-Monitor Go Probe $version"
grep -Fx 'OFFLINE_HISTORY="auto"' "$fixture/state/agent.conf"
grep -Fx 'AUTO_UPDATE="0"' "$fixture/state/agent.conf"
grep -Fx 'UA="cfsm test(+)"' "$fixture/state/agent.conf"
test "$(stat -c '%a' "$fixture/state/agent.conf")" = 600
test ! -e "$fixture/state/offline-history.sqlite"
config_sha=$(sha256sum "$fixture/state/agent.conf")
if go_install --server-id=bb04f54f-ded2-45bc-a400-d96a983ad995; then echo 'existing node unexpectedly overwritten' >&2; exit 1; fi
bash "$fixture/installer" update
if MOCK_FAIL_ACTIVATION=1 bash "$fixture/installer" update; then echo 'failed service start unexpectedly succeeded' >&2; exit 1; fi
test "$("$fixture/bin/fable-cfsm-agent" version)" = "CF-Server-Monitor Go Probe $version"
touch "$fixture/state/offline-history.sqlite"
bash "$fixture/installer" uninstall
[[ ! -e "$fixture/bin/fable-cfsm-agent" && ! -e "$fixture/units/fable-cfsm-agent.service" ]]
[[ -f "$fixture/state/offline-history.sqlite" ]]
test "$(sha256sum "$fixture/state/agent.conf")" = "$config_sha"
grep -Fx "https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v$version/SHA256SUMS" "$fixture/curl.log"
grep -Fx "https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v$version/fable-cfsm-agent-linux-amd64" "$fixture/curl.log"
! grep -q 'latest' "$fixture/curl.log"
echo 'Released installer passed the isolated Linux systemd lifecycle.'
