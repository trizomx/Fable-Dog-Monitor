#!/usr/bin/env bash
# Exercise both pinned releases with their actual binaries, but no host services.
set -euo pipefail
assets=$(realpath -- "${1:?pass the generated release directory}")
old_assets=$(realpath -- "${2:?pass the pinned 1.1.5c test assets}")
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture"/{mocks,run/systemd/system,run/lock,bin,units,active,enabled}
export MOCK_ROOT="$fixture" ASSETS="$assets" OLD_ASSETS="$old_assets"
export PATH="$fixture/mocks:$PATH"
cat > "$fixture/mocks/uname" <<'MOCK'
#!/bin/bash
case "$1" in -s) echo Linux;; -m) echo "${MOCK_ARCH:-x86_64}";; *) exit 1;; esac
MOCK
cat > "$fixture/mocks/id" <<'MOCK'
#!/bin/bash
test "$1" = -u && echo 0
MOCK
cat > "$fixture/mocks/systemctl" <<'MOCK'
#!/bin/bash
set -eu
printf '%s\n' "$*" >> "$MOCK_ROOT/systemctl.log"
op=$1; name="${!#}"
act="$MOCK_ROOT/active/$name"; ena="$MOCK_ROOT/enabled/$name"
case "$op" in
  daemon-reload) ;;
  is-active|status) test -e "$act";;
  is-enabled) test -e "$ena";;
  enable) touch "$ena";;
  stop) rm -f "$act";;
  disable)
    rm -f "$ena"
    if [[ "$*" == *--now* ]]; then rm -f "$act"; fi
    ;;
  start|restart)
    if [[ "$name" == fable-dog-agent.service ]]; then
      if [[ -e "$MOCK_ROOT/active/fable-cfsm-agent.service" ]]; then echo 'duplicate services' >&2; exit 8; fi
      if [[ -n "${MOCK_FAIL_ACTIVATION:-}" ]]; then exit 7; fi
    fi
    touch "$act"
    ;;
  *) exit 2;;
esac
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
if [[ "$url" == */agent-v1.1.5c/* ]]; then dir=$OLD_ASSETS; else dir=$ASSETS; fi
cp -- "$dir/$file" "$out"
if [[ -n "${MOCK_CORRUPT_BINARY:-}" && "$file" == fable-dog-agent-linux-* ]]; then printf 'corrupted\n' >> "$out"; fi
MOCK
chmod +x "$fixture"/mocks/*
rewrite(){
 sed -e "s|/var/lib/fable-cfsm-agent|$fixture/state|g" \
     -e "s|/usr/local/bin/fable-|$fixture/bin/fable-|g" \
     -e "s|/etc/systemd/system/|$fixture/units/|g" \
     -e "s|/run/lock|$fixture/run/lock|g" \
     -e "s|/run/systemd/system|$fixture/run/systemd/system|g" "$1" > "$2"
}
rewrite "$assets/install-fable-dog-agent.sh" "$fixture/new"
rewrite "$old_assets/install-fable-agent.sh" "$fixture/old"
install_fixture(){
  local script=$1; shift
  bash "$fixture/$script" install --url=https://monitor.example/update \
    --server-id=3f04f54f-ded2-45bc-a400-d96a983ad995 \
    "--secret=secret ' quoted" '--user-agent=cfsm test(+)' --ping-source=192.0.2.1 "$@"
}
old_service=fable-cfsm-agent.service
new_service=fable-dog-agent.service
new_exe="$fixture/bin/fable-dog-agent"
old_exe="$fixture/bin/fable-cfsm-agent"
new_unit="$fixture/units/$new_service"
old_unit="$fixture/units/$old_service"

if MOCK_ARCH=armv7l install_fixture new; then exit 1; fi
test ! -e "$fixture/state/agent.conf"
if MOCK_CORRUPT_BINARY=1 install_fixture new; then exit 1; fi
test ! -e "$new_exe"
install_fixture new
test "$("$new_exe" version)" = "Fable Dog Agent 1.1.5d"
test -e "$fixture/active/$new_service"
grep -Fx 'OFFLINE_HISTORY="auto"' "$fixture/state/agent.conf"
grep -Fx 'AUTO_UPDATE="0"' "$fixture/state/agent.conf"
grep -Fx 'UA="cfsm test(+)"' "$fixture/state/agent.conf"
test "$(stat -c '%a' "$fixture/state/agent.conf")" = 600
test ! -e "$fixture/state/offline-history.sqlite"
if install_fixture new --server-id=bb04f54f-ded2-45bc-a400-d96a983ad995; then exit 1; fi
bash "$fixture/new" update
bash "$fixture/new" uninstall

install_fixture old
test "$("$old_exe" version)" = "CF-Server-Monitor Go Probe 1.1.5c"
test -e "$fixture/active/$old_service"
printf 'fixture historical data' > "$fixture/state/offline-history.sqlite"
config_sha=$(sha256sum "$fixture/state/agent.conf" "$fixture/state/offline-history.sqlite")
# An unrelated service must never be inspected, stopped or modified.
printf 'unrelated upstream service' > "$fixture/units/cf-probe.service"
touch "$fixture/active/cf-probe.service"
if MOCK_FAIL_ACTIVATION=1 bash "$fixture/new" update; then echo 'rollback fixture unexpectedly migrated' >&2; exit 1; fi
test -x "$old_exe" && test -e "$old_unit"
test -e "$fixture/active/$old_service" && test -e "$fixture/enabled/$old_service"
test ! -e "$new_unit" && test ! -e "$new_exe"
test "$(sha256sum "$fixture/state/agent.conf" "$fixture/state/offline-history.sqlite")" = "$config_sha"
cp -p -- "$old_unit" "$fixture/original.unit"
printf 'foreign old service' > "$old_unit"
if bash "$fixture/new" update; then echo 'foreign unit unexpectedly migrated' >&2; exit 1; fi
mv -f -- "$fixture/original.unit" "$old_unit"
bash "$fixture/new" update
test -e "$fixture/active/$new_service" && test -e "$fixture/enabled/$new_service"
test ! -e "$old_unit" && test ! -e "$old_exe" && test ! -e "$fixture/active/$old_service"
test -e "$fixture/active/cf-probe.service"
test "$(sha256sum "$fixture/state/agent.conf" "$fixture/state/offline-history.sqlite")" = "$config_sha"
bash "$fixture/new" uninstall
test ! -e "$new_unit" && test ! -e "$new_exe"
install_fixture old
bash "$fixture/new" uninstall
test ! -e "$old_unit" && test ! -e "$old_exe"
test "$(sha256sum "$fixture/state/agent.conf" "$fixture/state/offline-history.sqlite")" = "$config_sha"
test -e "$fixture/active/cf-probe.service"
! grep -q 'cf-probe.service' "$fixture/systemctl.log"
! grep -q 'latest' "$fixture/curl.log"
echo 'Verified systemd fresh install, 1.1.5c migration, unchanged state, rollback, 1.1.5c/1.1.5d uninstall, and upstream isolation.'
