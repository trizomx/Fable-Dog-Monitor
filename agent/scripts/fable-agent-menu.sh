#!/usr/bin/env bash
# Source template: generated release asset embeds the public Agent version.
set -euo pipefail
readonly VERSION=__FABLE_AGENT_RELEASE_VERSION__
readonly TAG="agent-v$VERSION"
readonly BASE="https://github.com/trizomx/Fable-Dog-Monitor/releases/download/$TAG"
readonly SERVICE=fable-cfsm-agent
readonly STATE=/var/lib/fable-cfsm-agent
readonly CONFIG="$STATE/agent.conf"
readonly BINARY=/usr/local/bin/fable-cfsm-agent
service_file=''
init_kind=''
tmp=''
trap '[[ -z "$tmp" ]] || rm -rf -- "$tmp"' EXIT

die(){ printf '%s\n' "$*" >&2; exit 1; }
require_host(){
  [[ $(uname -s) == Linux ]] || die 'Linux is required; use the upstream installer on other platforms.'
  if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null; then
    init_kind=systemd
    service_file="/etc/systemd/system/$SERVICE.service"
  elif [[ -x /sbin/openrc-run ]] && command -v rc-service >/dev/null && command -v rc-update >/dev/null; then
    init_kind=openrc
    service_file="/etc/init.d/$SERVICE"
  else
    die 'Linux with systemd or Alpine/OpenRC is required. Use the upstream installer otherwise.'
  fi
}
service(){
  # OpenRC forks the supervisor itself. Never let it inherit fd 9, or
  # its long-lived process can keep the install lock after the CLI exits.
  if [[ "$init_kind" == systemd ]]; then systemctl "$1" "$SERVICE.service" 9>&-; else rc-service "$SERVICE" "$1" 9>&-; fi
}
service_reload(){
  if [[ "$init_kind" == systemd ]]; then systemctl daemon-reload; fi
}
service_enable(){
  if [[ "$init_kind" == systemd ]]; then systemctl enable "$SERVICE.service"; else rc-update add "$SERVICE" default; fi
}
service_disable(){
  if [[ "$init_kind" == systemd ]]; then
    systemctl disable --now "$SERVICE.service"
  else
    rc-service --ifstarted "$SERVICE" stop 9>&- || return
    if [[ -L "/etc/runlevels/default/$SERVICE" ]]; then rc-update del "$SERVICE" default; fi
  fi
}
service_active(){
  if [[ "$init_kind" == systemd ]]; then
    systemctl is-active --quiet "$SERVICE.service"
  else
    rc-service "$SERVICE" status >/dev/null
  fi
}
service_logs(){
  if [[ "$init_kind" == systemd ]]; then
    journalctl -u "$SERVICE.service" -n 100 --no-pager
  elif command -v logread >/dev/null && logread >/dev/null 2>&1; then
    { logread | grep -F "$SERVICE" || true; } | tail -n 100
  elif [[ -r /var/log/messages ]]; then
    { grep -F "$SERVICE" /var/log/messages || true; } | tail -n 100
  else
    die 'No syslog output found; enable syslog to collect OpenRC service logs.'
  fi
}
write_service_file(){
  if [[ "$init_kind" == openrc ]]; then
    cat > "$service_file.new" <<OC
#!/sbin/openrc-run
description="Fable CF-Server-Monitor Agent"
supervisor="supervise-daemon"
command="$BINARY"
command_args="run -instance=fable -config=$CONFIG"
respawn_delay=5
respawn_max=0
output_logger="logger -t $SERVICE"
error_logger="logger -t $SERVICE"
depend() {
  use net logger
  after firewall
}
OC
    chmod 0755 "$service_file.new"
  else
    cat > "$service_file.new" <<SD
[Unit]
Description=Fable CF-Server-Monitor Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=$BINARY run -instance=fable -config=$CONFIG
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
SD
    chmod 0644 "$service_file.new"
  fi
  mv -f -- "$service_file.new" "$service_file"
}
root_lock(){
  require_host
  [[ $(id -u) == 0 ]] || die 'Run this operation as root (e.g. sudo bash install-fable-agent.sh).'
  command -v flock >/dev/null || die 'flock is required.'
  mkdir -p /run/lock
  exec 9>/run/lock/fable-cfsm-agent.lock
  flock -x -w 30 9 || die 'Another Fable Agent operation is still running.'
}
valid_value(){
  [[ "$2" != *$'\n'* && "$2" != *$'\r'* && "$2" != *'"'* ]] || die "Invalid $1 (line breaks and double quotes are not supported)."
}
safe_value(){ valid_value "$1" "$2"; printf '%s="%s"\n' "$1" "$2"; }
read_value(){
  local line
  line=$(grep -m1 "^$1=" "$CONFIG" || :)
  line="${line#*=}"; line="${line#\"}"; printf '%s\n' "${line%\"}"
}

download(){
  local arch dep asset sum
  case "$(uname -m)" in
    x86_64) arch=amd64;;
    arm64|aarch64) arch=arm64;;
    *) die 'Only Linux amd64 and arm64 are supported; use the upstream installer on other architectures.';;
  esac
  [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+c$ ]] || die 'Download the generated installer from a tagged release.'
  for dep in curl sha256sum; do command -v "$dep" >/dev/null || die "$dep is required."; done
  tmp=$(mktemp -d)
  asset="fable-cfsm-agent-linux-$arch"
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 30 --max-filesize 16384 \
    "$BASE/SHA256SUMS" -o "$tmp/SHA256SUMS"
  [[ $(wc -c < "$tmp/SHA256SUMS") -le 16384 ]] || die 'Release checksum file too large.'
  sum=$(awk -v asset="$asset" '$2 == asset { if (++matches > 1) exit 1; hash=$1 } END { if (matches == 1) print hash }' "$tmp/SHA256SUMS")
  [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || die 'Invalid or missing architecture checksum.'
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 120 --max-filesize 67108864 \
    "$BASE/$asset" -o "$tmp/agent"
  (cd "$tmp" && printf '%s  agent\n' "$sum" | sha256sum -c -)
  chmod 0755 "$tmp/agent"
  [[ $("$tmp/agent" version) == "CF-Server-Monitor Go Probe $VERSION" ]] || die 'Binary and release version disagree.'
  printf 'Verified Fable Agent %s (%s).\n' "$VERSION" "$arch"
}
version_guard(){
  [[ -x "$BINARY" ]] || return 0
  local installed=$("$BINARY" version)
  installed="${installed#CF-Server-Monitor Go Probe }"
  [[ "$installed" =~ ^[0-9]+\.[0-9]+\.[0-9]+c$ ]] || die 'The existing binary is not a recognized Fable release; refusing to overwrite it.'
  [[ $(printf '%s\n%s\n' "$installed" "$VERSION" | LC_ALL=C sort -V | tail -n1) == "$VERSION" ]] ||
    die "Installed Fable Agent $installed is newer than $VERSION; refusing to downgrade."
}

validate_config_input(){
  [[ "$addr" =~ ^https://[^[:space:]]+/update/?$ ]] || die 'Use the existing HTTPS /update URL.'
  [[ -z "$node_id" || "$node_id" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || die 'Invalid node UUID.'
  [[ -n "$secret" ]] || die 'Secret cannot be empty.'
  [[ "$mode" =~ ^(auto|on|off)$ ]] || die 'Invalid history mode.'
  [[ "$ping" =~ ^[0-9a-fA-F:.]*$ ]] || die 'Ping source must be an IP address.'
  [[ ${#name} -le 400 && ${#ua} -le 128 ]] || die 'Name or user agent too long.'
  valid_value WORKER_URL "$addr"
  valid_value SECRET "$secret"
  valid_value NAME "$name"
  valid_value UA "$ua"
}
save_new_config(){
  local new="$STATE/agent.conf.new"
  (umask 077; {
    safe_value WORKER_URL "$addr"
    safe_value SERVER_ID "$node_id"
    safe_value SECRET "$secret"
    safe_value NAME "$name"
    safe_value PING_SOURCE "$ping"
    safe_value UA "$ua"
    safe_value OFFLINE_HISTORY "$mode"
    safe_value AUTO_UPDATE 0
  } > "$new")
  mv -f -- "$new" "$CONFIG"
}

install_or_update(){
  local op=$1; shift
  local addr='' node_id='' secret='' mode=auto name='' ua='' ping='' noninteractive=0
  while [[ $# != 0 ]]; do
    noninteractive=1
    case "$1" in
      --url=*) addr="${1#*=}";;
      --server-id=*) node_id="${1#*=}";;
      --secret=*) secret="${1#*=}";;
      --offline-history=*) mode="${1#*=}";;
      --name=*) name="${1#*=}";;
      --user-agent=*) ua="${1#*=}";;
      --ping-source=*) ping="${1#*=}";;
      *) die 'Unknown installer option. Run with --help.';;
    esac
    shift
  done
  [[ "$op" != update || "$noninteractive" == 0 ]] || die 'Update retains the existing configuration and does not accept install parameters.'
  root_lock
  local installed_node
  if [[ -s "$CONFIG" ]]; then
    if ((noninteractive)); then
      validate_config_input
      installed_node=$(read_value SERVER_ID)
      [[ "$(read_value WORKER_URL)" == "$addr" && ( -z "$node_id" || "$installed_node" == "$node_id" ) ]] ||
        die 'This service already has a different configured node. Existing configuration was not changed.'
    fi
  else
    [[ "$op" == install ]] || die 'Install first.'
    if ((!noninteractive)); then
      [[ -t 0 ]] || die 'Pass installation parameters or run the interactive script in a terminal.'
      IFS= read -r -p 'Current HTTPS /update URL: ' addr
      IFS= read -r -p 'Existing node UUID (blank = auto-discovery): ' node_id
      IFS= read -r -s -p 'Agent secret: ' secret; echo
      IFS= read -r -p 'History (auto/on/off) [auto]: ' mode
      mode=${mode:-auto}
    fi
    validate_config_input
  fi
  version_guard
  download
  install -d -m 0700 "$STATE"
  [[ -s "$CONFIG" ]] || save_new_config
  if [[ -x "$BINARY" ]]; then install -m 0755 "$BINARY" "$tmp/previous"; fi
  if [[ -f "$service_file" ]]; then cp -p -- "$service_file" "$tmp/previous.service"; fi
  install -m 0755 "$tmp/agent" "$BINARY.new"
  mv -f -- "$BINARY.new" "$BINARY"
  write_service_file
  if ! { service_reload && service_enable && service restart && service_active; }; then
    if [[ -f "$tmp/previous" ]]; then
      install -m 0755 "$tmp/previous" "$BINARY"
    else
      service_disable || true
      rm -f -- "$BINARY"
    fi
    if [[ -f "$tmp/previous.service" ]]; then
      cp -p -- "$tmp/previous.service" "$service_file"
    else
      rm -f -- "$service_file"
    fi
    service_reload || true
    if [[ -f "$tmp/previous.service" ]]; then service restart || true; fi
    die 'Service startup failed; the previous installation, configuration and history were preserved.'
  fi
  echo 'Ready. Automatic updates are off. Do not run another probe using the same node UUID.'
}

uninstall(){
  root_lock
  if [[ -f "$service_file" ]]; then service_disable; fi
  rm -f -- "$service_file" "$BINARY"
  service_reload
  echo "Uninstalled Fable Agent only. Configuration and SQLite history remain in $STATE."
}
usage(){
  cat <<'HELP'
bash install-fable-agent.sh [install|update|start|stop|restart|status|logs|uninstall]
  install --url=https://example.net/update --secret=... [--server-id=UUID]
          [--name=NAME] [--user-agent=UA] [--ping-source=IP] [--offline-history=auto|on|off]
  Linux amd64/arm64: systemd or Alpine/OpenRC. Alpine prerequisites:
    apk add --no-cache bash ca-certificates curl coreutils flock
  Use existing node UUID, or omit it to use the site's auto-discovery.
  When switching an existing node, stop the old Agent first to avoid dual reports.
  With no argument, open the interactive menu. Uninstall keeps configuration and data.
HELP
}
if [[ $# == 0 ]]; then
  echo '1) Install  2) Update  3) Status  4) Start  5) Stop  6) Restart  7) Logs  8) Uninstall  0) Exit'
  IFS= read -r -p 'Choice: ' choice
  case "$choice" in
    1) set -- install;; 2) set -- update;; 3) set -- status;;
    4) set -- start;; 5) set -- stop;; 6) set -- restart;;
    7) set -- logs;; 8) set -- uninstall;; 0) exit 0;; *) usage; exit 1;;
  esac
fi
op=$1; shift
case "$op" in
  install|update) install_or_update "$op" "$@";;
  start|stop|restart) [[ $# == 0 ]] || die 'Unexpected arguments.'; root_lock; service "$op";;
  status) require_host
    if [[ "$init_kind" == systemd ]]; then systemctl status "$SERVICE.service" --no-pager; else service status; fi;;
  logs) require_host; service_logs;;
  uninstall) [[ $# == 0 ]] || die 'Unexpected arguments.'; uninstall;;
  help|--help|-h) usage;;
  *) usage; exit 1;;
esac
