#!/usr/bin/env bash
# Exercise both pinned releases with their actual binaries, but no host services.
set -euo pipefail
assets=$(realpath -- "${1:?pass the generated release directory}")
old_assets=$(realpath -- "${2:?pass the pinned 1.1.5c test assets}")
version=$(jq -er '.version' "$assets/agent-index.json")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+[e-z]$ ]]
script_current=$(sed -n 's/^script_version=//p' "$assets/agent-channel.txt")
[[ "$script_current" == "$version" || "$script_current" =~ ^${version//./[.]}[.][0-9]+$ ]]
script_revision=0
if [[ "$script_current" != "$version" ]]; then script_revision=${script_current#"$version".}; fi
script_next="$version.$((10#$script_revision + 1))"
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
cat > "$fixture/mocks/stat" <<'MOCK'
#!/bin/bash
# Only this fixture pretends to be root; preserve the real file mode checks.
if [[ "$1" == -c && "$2" == '%u:%a' && "$3" == "$MOCK_ROOT/state/panel-upgrade.enabled" ]]; then
  printf '0:%s\n' "$(/usr/bin/stat -c '%a' "$3")"
else
  exec /usr/bin/stat "$@"
fi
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
      if [[ -n "${MOCK_FAIL_VERSION:-}" &&
        $("$MOCK_ROOT/bin/fable-dog-agent" version) == "Fable Dog Agent $MOCK_FAIL_VERSION" ]]; then exit 7; fi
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
    https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent*/*|https://raw.githubusercontent.com/trizomx/Fable-Dog-Monitor/main/agent/updates/stable.txt)
      url=$1; file=${1##*/};;
    -o) out=$2; shift;;
  esac
  shift
done
printf '%s\n' "$url" >> "$MOCK_ROOT/curl.log"
if [[ "$file" == stable.txt ]]; then
  cp -- "${MOCK_CHANNEL:-$ASSETS/agent-channel.txt}" "$out"
  exit 0
fi
if [[ "$url" == */agent-v1.1.5c/* ]]; then dir=$OLD_ASSETS
elif [[ "$url" == */agent-script-v*/* ]]; then dir=${MOCK_SCRIPT_ASSETS:-$ASSETS}
elif [[ -n "${MOCK_REMOTE_VERSION:-}" && "$url" == */agent-v"$MOCK_REMOTE_VERSION"/* ]]; then dir=$MOCK_REMOTE_ASSETS
else dir=$ASSETS
fi
cp -- "$dir/$file" "$out"
if [[ -n "${MOCK_BAD_SCRIPT:-}" && "$file" == fable-dog-agent.sh ]]; then printf 'corrupt' >> "$out"; fi
if [[ -n "${MOCK_CORRUPT_BINARY:-}" && "$file" == fable-dog-agent-linux-* ]]; then printf 'corrupted\n' >> "$out"; fi
if [[ "$file" == fable-dog-agent-linux-* ]]; then
  # Simulate root revoking authorization independently during a download.
  if [[ -n "${MOCK_REVOKE_DURING_DOWNLOAD:-}" ]]; then rm -f "$MOCK_ROOT/state/panel-upgrade.enabled"; fi
  if [[ -n "${MOCK_REBIND_DURING_DOWNLOAD:-}" ]]; then
    sed -i 's|^WORKER_URL=.*|WORKER_URL="https://new-worker.example/update"|' "$MOCK_ROOT/state/agent.conf"
  fi
fi
MOCK
chmod +x "$fixture"/mocks/*
rewrite(){
 sed -e "s|/var/lib/fable-cfsm-agent|$fixture/state|g" \
     -e "s|/usr/local/bin/fable-|$fixture/bin/fable-|g" \
     -e "s|/etc/systemd/system/|$fixture/units/|g" \
     -e "s|/run/lock|$fixture/run/lock|g" \
     -e "s|/run/systemd/system|$fixture/run/systemd/system|g" "$1" > "$2"
}
rewrite "$assets/fable-dog-agent.sh" "$fixture/new"
rewrite "$old_assets/install-fable-agent.sh" "$fixture/old"
mkdir "$fixture/paired-base"
cp "$fixture/new" "$fixture/paired-base/fable-dog-agent.sh"
base_script_sum=$(sha256sum "$fixture/paired-base/fable-dog-agent.sh")
sed -e "s/^script_tag=.*/script_tag=agent-script-v$script_current/"   -e "s/^script_sha256=.*/script_sha256=${base_script_sum%% *}/" "$assets/agent-channel.txt" > "$fixture/paired-base-channel"
export MOCK_CHANNEL="$fixture/paired-base-channel" MOCK_SCRIPT_ASSETS="$fixture/paired-base"
install_fixture(){
  local script=$1; shift
  bash "$fixture/$script" install --url=https://monitor.example/update \
    --server-id=3f04f54f-ded2-45bc-a400-d96a983ad995 \
    "--secret=secret ' quoted" '--user-agent=cfsm test(+)' --ping-source=192.0.2.1 "$@"
}
old_service=fable-cfsm-agent.service
new_service=fable-dog-agent.service
new_exe="$fixture/bin/fable-dog-agent"
manager="$fixture/bin/fable-dog-agent.sh"
old_exe="$fixture/bin/fable-cfsm-agent"
new_unit="$fixture/units/$new_service"
old_unit="$fixture/units/$old_service"

if MOCK_ARCH=armv7l install_fixture new; then exit 1; fi
test ! -e "$fixture/state/agent.conf"
if install_fixture new --panel-upgrade=invalid; then exit 1; fi
if MOCK_CORRUPT_BINARY=1 install_fixture new; then exit 1; fi
test ! -e "$new_exe"
install_fixture new
test "$("$new_exe" version)" = "Fable Dog Agent $version"
test -e "$fixture/active/$new_service"
grep -Fx 'OFFLINE_HISTORY="auto"' "$fixture/state/agent.conf"
grep -Fx 'AUTO_UPDATE="0"' "$fixture/state/agent.conf"
grep -Fx 'UA="cfsm test(+)"' "$fixture/state/agent.conf"
test "$(stat -c '%a' "$fixture/state/agent.conf")" = 600
test ! -e "$fixture/state/offline-history.sqlite"
if grep -Fxq "readonly FABLE_PAIRED_UPGRADE=1" "$fixture/new"; then
  test "$(stat -c '%a' "$fixture/state/panel-upgrade.enabled")" = 600
fi
test -x "$manager"
old_manager_sha=$(sha256sum "$manager")
ops_before=$(wc -l < "$fixture/systemctl.log")
install_fixture new
test "$(sha256sum "$manager")" = "$old_manager_sha"
test "$(wc -l < "$fixture/systemctl.log")" -eq "$ops_before"

# Local denial remains in place even on a repeated install without parameters.
install_fixture new --panel-upgrade=off
test ! -e "$fixture/state/panel-upgrade.enabled"
install_fixture new
test ! -e "$fixture/state/panel-upgrade.enabled"
test "$(wc -l < "$fixture/systemctl.log")" -eq "$ops_before"

# Agent and script no-op results expose current/target without restarting.
bash "$manager" update-script | grep -F '无需更新'
bash "$manager" update-agent | grep -F '无需更新'
test "$(wc -l < "$fixture/systemctl.log")" -eq "$ops_before"
agent_sha=$(sha256sum "$new_exe")
mkdir "$fixture/script-release"
# An independently versioned script needs no agent binary release.
sed "s/^readonly SCRIPT_VERSION=.*/readonly SCRIPT_VERSION='$script_next'/" "$fixture/new" > "$fixture/script-release/fable-dog-agent.sh"
new_digest=$(sha256sum "$fixture/script-release/fable-dog-agent.sh" | cut -d' ' -f1)
sed -e "s/^script_version=.*/script_version=$script_next/" -e "s/^script_tag=.*/script_tag=agent-script-v$script_next/" \
    -e "s/^script_sha256=.*/script_sha256=$new_digest/" "$assets/agent-channel.txt" > "$fixture/script-channel"
ops_before=$(wc -l < "$fixture/systemctl.log")
if MOCK_CHANNEL="$fixture/script-channel" MOCK_SCRIPT_ASSETS="$fixture/script-release" MOCK_BAD_SCRIPT=1 bash "$manager" update-script; then
  echo 'corrupt manager unexpectedly updated' >&2; exit 1
fi
test "$(sha256sum "$manager")" = "$old_manager_sha"
MOCK_CHANNEL="$fixture/script-channel" MOCK_SCRIPT_ASSETS="$fixture/script-release" bash "$manager" update-script
grep -Fx "readonly SCRIPT_VERSION='$script_next'" "$manager"
test "$(sha256sum "$new_exe")" = "$agent_sha"
test "$(wc -l < "$fixture/systemctl.log")" -eq "$ops_before"

# Keep later fixtures on their frozen source pair after testing script-only updates.
install -m 0755 "$fixture/new" "$manager"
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
test -x "$manager"
test ! -e "$new_unit" && test ! -e "$new_exe"
install_fixture old
bash "$fixture/new" uninstall
test ! -e "$old_unit" && test ! -e "$old_exe"
test "$(sha256sum "$fixture/state/agent.conf" "$fixture/state/offline-history.sqlite")" = "$config_sha"
test -e "$fixture/active/cf-probe.service"
! grep -q 'cf-probe.service' "$fixture/systemctl.log"
! grep -q 'latest' "$fixture/curl.log"
echo 'Verified systemd fresh install, 1.1.5c migration, unchanged state, rollback, new and 1.1.5c uninstall, and upstream isolation.'

# No release of the synthetic next version: these are frozen local assets. A
# real OpenRC fixture also verifies launcher survival through process restart.
if [[ "$version" =~ [g-z]$ ]]; then
  install_fixture new
  test ! -e "$fixture/state/panel-upgrade.enabled"
  IFS=. read -r major minor patchrev <<< "$version"
  patch=${patchrev%?}
  next="$major.$minor.$((10#$patch+1))${patchrev: -1}"
  job=592cadd4-1e1d-45ab-ac6c-e4883f1fe78c
  deadline=$(( $(date +%s) * 1000 + 300000 ))
  expired=$(( $(date +%s) * 1000 - 1000 ))
  scope=$(printf '%s\0%s' https://monitor.example/update 3f04f54f-ded2-45bc-a400-d96a983ad995 | sha256sum)
  scope=${scope%% *}
  export MOCK_REMOTE_VERSION="$next" MOCK_REMOTE_ASSETS="$fixture/remote-assets"
  mkdir "$MOCK_REMOTE_ASSETS"
  cat > "$MOCK_REMOTE_ASSETS/fable-dog-agent-linux-amd64" <<MOCK
#!/bin/sh
test "\$1" = version || exit 5
printf '%s\n' 'Fable Dog Agent $next'
MOCK
  sum=$(sha256sum "$MOCK_REMOTE_ASSETS/fable-dog-agent-linux-amd64")
  remote_channel="$fixture/remote-channel"
  sed -e "s/^readonly VERSION=.*/readonly VERSION=$next/" -e "s/^readonly SCRIPT_VERSION=.*/readonly SCRIPT_VERSION='$next'/"     "$fixture/new" > "$MOCK_REMOTE_ASSETS/fable-dog-agent.sh"
  remote_script_sum=$(sha256sum "$MOCK_REMOTE_ASSETS/fable-dog-agent.sh")
  printf '%s\n' schema=1 "agent_version=$next" "agent_tag=agent-v$next" "agent_amd64_sha256=${sum%% *}"     "script_version=$next" "script_tag=agent-v$next" "script_sha256=${remote_script_sum%% *}" > "$remote_channel"
  exercise_panel(){
    bash "$manager" __panel-apply-upgrade "$job" "$version" "$1" "${2:-$deadline}" "${3:-$scope}"
  }
  ops_before=$(wc -l < "$fixture/curl.log")
  if exercise_panel "$next"; then exit 1; fi
  test "$(wc -l < "$fixture/curl.log")" -eq "$ops_before"
  bash "$manager" allow-panel-upgrade on
  if exercise_panel 'https://example.invalid/fake'; then exit 1; fi
  if exercise_panel "$version"; then exit 1; fi
  if exercise_panel "$next" "$expired"; then exit 1; fi
  if exercise_panel "$next" "$deadline" "$(printf '%064d' 0)"; then exit 1; fi
  test "$(wc -l < "$fixture/curl.log")" -eq "$ops_before"
  test "$(cat "$fixture/state/panel-upgrade-result")" = "$job failed"
  if exercise_panel "$next"; then exit 1; fi # Actual index is still the source version.
  test "$(wc -l < "$fixture/curl.log")" -eq "$((ops_before + 1))"
  if MOCK_CHANNEL="$remote_channel" MOCK_REVOKE_DURING_DOWNLOAD=1 exercise_panel "$next"; then exit 1; fi
  test "$(cat "$fixture/state/panel-upgrade-result")" = "$job failed"
  test "$( "$new_exe" version )" = "Fable Dog Agent $version"
  bash "$manager" allow-panel-upgrade on
  cp "$fixture/state/agent.conf" "$fixture/source-config"
  if MOCK_CHANNEL="$remote_channel" MOCK_REBIND_DURING_DOWNLOAD=1 exercise_panel "$next"; then exit 1; fi
  mv "$fixture/source-config" "$fixture/state/agent.conf"
  test "$( "$new_exe" version )" = "Fable Dog Agent $version"
  agent_sha=$(sha256sum "$new_exe")
  baseline_manager="$(sha256sum "$manager")"
  if MOCK_CHANNEL="$remote_channel" MOCK_BAD_SCRIPT=1 exercise_panel "$next"; then exit 1; fi
  test "$(sha256sum "$manager")" = "$baseline_manager"
  if MOCK_CHANNEL="$remote_channel" MOCK_FAIL_VERSION="$next" exercise_panel "$next"; then exit 1; fi
  test "$(sha256sum "$manager")" = "$baseline_manager"
  test "$(cat "$fixture/state/panel-upgrade-result")" = "$job failed"
  test "$(sha256sum "$new_exe")" = "$agent_sha"
  test -e "$fixture/active/$new_service"
  MOCK_CHANNEL="$remote_channel" exercise_panel "$next"
  test "$(cat "$fixture/state/panel-upgrade-result")" = "$job finished"
  cmp "$manager" "$MOCK_REMOTE_ASSETS/fable-dog-agent.sh"
  test "$( "$new_exe" version )" = "Fable Dog Agent $next"
  test "$(sha256sum "$fixture/state/agent.conf" "$fixture/state/offline-history.sqlite")" = "$config_sha"
  bash "$manager" allow-panel-upgrade off
  test ! -e "$fixture/state/panel-upgrade.enabled"
  bash "$manager" uninstall
  test ! -e "$fixture/state/panel-upgrade-result"
  echo 'Verified panel opt-in/out, fixed exact match, expiry, live opt-out/rebind, source rollback, and verified one-time update.'
fi

# Fresh install explicitly denying permission never writes the opt-in marker.
if grep -Fxq "readonly FABLE_PAIRED_UPGRADE=1" "$fixture/new"; then
  rm -f "$fixture/state/agent.conf" "$manager"
  install_fixture new --panel-upgrade=off
  test ! -e "$fixture/state/panel-upgrade.enabled"
  install_fixture new --panel-upgrade=on
  test "$(stat -c '%a' "$fixture/state/panel-upgrade.enabled")" = 600
  install_fixture new
  test -e "$fixture/state/panel-upgrade.enabled"
  bash "$manager" uninstall
fi
