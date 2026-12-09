#!/usr/bin/env bash
# Run only inside a disposable Alpine namespace/container, never the host.
# It exercises real OpenRC with local release files substituted for downloads.
set -euo pipefail
[[ "${FABLE_ALPINE_TEST_ROOT:-}" == 1 && -r /etc/alpine-release && $(id -u) == 0 ]] || {
  echo 'Run only from the release workflow in an isolated Alpine root.' >&2; exit 1;
}
assets=${1:?pass the generated release directory}
release=$(cat /etc/alpine-release)
version=$(< "$assets/agent-index.json")
version=$(printf '%s\n' "$version" | sed -n 's/.*"version": "\([^"]*\)".*/\1/p')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+c$ ]]
[[ ! -e /etc/init.d/fable-cfsm-agent && ! -e /var/lib/fable-cfsm-agent ]]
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
    https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v*/*) source_file=${1##*/};;
    -o) out=$2; shift;;
  esac
  shift
done
cp -- "$FABLE_FIXTURE_ASSETS/$source_file" "$out"
CURL
chmod +x /tmp/fable-fixture-bin/curl
export FABLE_FIXTURE_ASSETS="$assets"
export PATH="/tmp/fable-fixture-bin:$PATH"
installer(){ bash "$assets/install-fable-agent.sh" "$@"; }
wait_for_agent(){
  for _ in {1..40}; do
    if pgrep -f '^/usr/local/bin/fable-cfsm-agent run ' >/dev/null; then return 0; fi
    sleep .1
  done
  installer status || true
  installer logs || true
  echo 'OpenRC did not start the real Agent process.' >&2
  return 1
}
trap 'if [[ -e /etc/init.d/fable-cfsm-agent ]]; then installer uninstall || true; fi' EXIT
installer install --url=https://127.0.0.1:9/update --server-id=3f04f54f-ded2-45bc-a400-d96a983ad995 \
  --secret=fixture-secret --ping-source=127.0.0.1 --user-agent='Alpine test'
wait_for_agent
test -L /etc/runlevels/default/fable-cfsm-agent
test "$(/usr/local/bin/fable-cfsm-agent version)" = "CF-Server-Monitor Go Probe $version"
installer status
grep -Fx 'OFFLINE_HISTORY="auto"' /var/lib/fable-cfsm-agent/agent.conf
test ! -e /var/lib/fable-cfsm-agent/offline-history.sqlite
config_sha=$(sha256sum /var/lib/fable-cfsm-agent/agent.conf)
installer stop
! pgrep -f '^/usr/local/bin/fable-cfsm-agent run ' >/dev/null
installer start
wait_for_agent
installer update
wait_for_agent
installer status
touch /var/lib/fable-cfsm-agent/offline-history.sqlite
installer uninstall
test ! -e /etc/init.d/fable-cfsm-agent
test ! -e /etc/runlevels/default/fable-cfsm-agent
! pgrep -f '^/usr/local/bin/fable-cfsm-agent run ' >/dev/null
test -f /var/lib/fable-cfsm-agent/offline-history.sqlite
test "$config_sha" = "$(sha256sum /var/lib/fable-cfsm-agent/agent.conf)"
echo "Alpine $release real OpenRC lifecycle OK: install, start/stop/status, update, uninstall, retained history."
