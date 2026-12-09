#!/usr/bin/env bash
# Run only inside a disposable Alpine namespace/container, never the host.
# It exercises real OpenRC with local release files substituted for downloads.
set -euo pipefail
[[ "${FABLE_ALPINE_TEST_ROOT:-}" == 1 && -r /etc/alpine-release && $(id -u) == 0 ]] || {
  echo 'Run only from the release workflow in an isolated Alpine root.' >&2; exit 1;
}
assets=${1:?pass the generated release directory}
old_assets=${2:?pass the pinned 1.1.5c test assets}
release=$(cat /etc/alpine-release)
version=$(< "$assets/agent-index.json")
version=$(printf '%s\n' "$version" | sed -n 's/.*"version": "\([^"]*\)".*/\1/p')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+[e-z]$ ]]
[[ ! -e /etc/init.d/fable-cfsm-agent && ! -e /etc/init.d/fable-dog-agent && ! -e /var/lib/fable-cfsm-agent ]]
echo "Alpine $release: $(rc-service --version)"
mkdir -p /run/openrc /run/lock /tmp/fable-fixture-bin
printf '%s\n' default > /run/openrc/softlevel
printf '\nrc_sys="docker"\nrc_cgroup_mode="none"\n' >> /etc/rc.conf
busybox syslogd -C64 || echo 'Fixture syslog unavailable; validating the Agent process directly.'
cat > /etc/init.d/fable-fixture-net <<'NET'
#!/sbin/openrc-run
depend(){ provide net; }
start(){ return 0; }
stop(){ return 0; }
NET
chmod +x /etc/init.d/fable-fixture-net
rc-service fable-fixture-net start
cat > /tmp/fable-fixture-bin/curl <<'CURL'
#!/bin/bash
set -euo pipefail
while (($#)); do
  case "$1" in
    https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v*/*|https://raw.githubusercontent.com/trizomx/Fable-Dog-Monitor/main/agent/updates/stable.txt) source_url=$1; source_file=${1##*/};;
    -o) out=$2; shift;;
  esac
  shift
done
if [[ "$source_file" == stable.txt ]]; then
  cp -- "$FABLE_FIXTURE_ASSETS/agent-channel.txt" "$out"
  exit 0
fi
if [[ "$source_url" == */agent-v1.1.5c/* ]]; then dir=$FABLE_FIXTURE_OLD_ASSETS; else dir=$FABLE_FIXTURE_ASSETS; fi
cp -- "$dir/$source_file" "$out"
CURL
export REAL_RC_SERVICE=$(command -v rc-service)
cat > /tmp/fable-fixture-bin/rc-service <<'RC'
#!/bin/bash
if [[ -n "${FIXTURE_FAIL_NEW:-}" && "$*" == "fable-dog-agent restart" ]]; then exit 7; fi
exec "$REAL_RC_SERVICE" "$@"
RC
chmod +x /tmp/fable-fixture-bin/{curl,rc-service}
export FABLE_FIXTURE_ASSETS="$assets"
export FABLE_FIXTURE_OLD_ASSETS="$old_assets"
export PATH="/tmp/fable-fixture-bin:$PATH"
installer(){ bash "$assets/fable-dog-agent.sh" "$@"; }
old_installer(){ bash "$old_assets/install-fable-agent.sh" "$@"; }
install_fixture(){
  "$1" install --url=https://127.0.0.1:9/update --server-id=3f04f54f-ded2-45bc-a400-d96a983ad995 \
    --secret=fixture-secret --ping-source=127.0.0.1 --user-agent='Alpine test'
}
wait_for_agent(){
  local binary=$1
  for _ in {1..40}; do
    if pgrep -f "^/usr/local/bin/$binary run " >/dev/null; then return 0; fi
    sleep .1
  done
  echo "OpenRC did not start $binary." >&2
  return 1
}
trap 'if [[ -e /etc/init.d/fable-dog-agent || -e /etc/init.d/fable-cfsm-agent ]]; then installer uninstall || true; fi' EXIT
install_fixture installer
wait_for_agent fable-dog-agent
test -L /etc/runlevels/default/fable-dog-agent
test "$(/usr/local/bin/fable-dog-agent version)" = "Fable Dog Agent $version"
installer status
test -x /usr/local/bin/fable-dog-agent.sh
/usr/local/bin/fable-dog-agent.sh update-script | grep -F 无需更新
/usr/local/bin/fable-dog-agent.sh update-agent | grep -F 无需更新
grep -Fx 'OFFLINE_HISTORY="auto"' /var/lib/fable-cfsm-agent/agent.conf
test ! -e /var/lib/fable-cfsm-agent/offline-history.sqlite
installer stop
! pgrep -f '^/usr/local/bin/fable-dog-agent run ' >/dev/null
installer start
wait_for_agent fable-dog-agent
installer uninstall

install_fixture old_installer
wait_for_agent fable-cfsm-agent
printf 'retained history fixture' > /var/lib/fable-cfsm-agent/offline-history.sqlite
config_sha=$(sha256sum /var/lib/fable-cfsm-agent/{agent.conf,offline-history.sqlite})
if FIXTURE_FAIL_NEW=1 installer update; then echo 'expected a failed activation and rollback' >&2; exit 1; fi
wait_for_agent fable-cfsm-agent
test -L /etc/runlevels/default/fable-cfsm-agent
test ! -e /etc/init.d/fable-dog-agent
test -x /usr/local/bin/fable-dog-agent.sh
installer update
wait_for_agent fable-dog-agent
test ! -e /etc/init.d/fable-cfsm-agent
test ! -e /etc/runlevels/default/fable-cfsm-agent
! pgrep -f '^/usr/local/bin/fable-cfsm-agent run ' >/dev/null
test -L /etc/runlevels/default/fable-dog-agent
installer status
installer uninstall
test ! -e /etc/init.d/fable-dog-agent
test -x /usr/local/bin/fable-dog-agent.sh
test ! -e /etc/runlevels/default/fable-dog-agent
! pgrep -f '^/usr/local/bin/fable-dog-agent run ' >/dev/null
test "$config_sha" = "$(sha256sum /var/lib/fable-cfsm-agent/{agent.conf,offline-history.sqlite})"
install_fixture old_installer
wait_for_agent fable-cfsm-agent
installer uninstall
test ! -e /etc/init.d/fable-cfsm-agent
! pgrep -f '^/usr/local/bin/fable-cfsm-agent run ' >/dev/null
test "$config_sha" = "$(sha256sum /var/lib/fable-cfsm-agent/{agent.conf,offline-history.sqlite})"
echo "Alpine $release real OpenRC: install, 1.1.5c migration and rollback, new/legacy uninstalls, retained configuration and history."
