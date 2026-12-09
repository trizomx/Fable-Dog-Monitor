#!/usr/bin/env bash
# Source template: generated release asset embeds the public Agent version.
set -euo pipefail
readonly VERSION=__FABLE_AGENT_RELEASE_VERSION__
readonly TAG="agent-v$VERSION"
readonly BASE="https://github.com/trizomx/Fable-Dog-Monitor/releases/download/$TAG"
readonly SERVICE=fable-dog-agent
readonly LEGACY_SERVICE=fable-cfsm-agent
readonly STATE=/var/lib/fable-cfsm-agent
readonly CONFIG="$STATE/agent.conf"
readonly BINARY=/usr/local/bin/fable-dog-agent
readonly LEGACY_BINARY=/usr/local/bin/fable-cfsm-agent
service_file=''
legacy_file=''
init_kind=''
tmp=''
legacy_rollback=0
legacy_was_active=0
legacy_was_enabled=0
new_rollback=0
new_was_active=0
new_was_enabled=0
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

die(){ printf '%s\n' "$*" >&2; exit 1; }
require_host(){
  [[ $(uname -s) == Linux ]] || die 'Linux is required; use the upstream installer on other platforms.'
  if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null; then
    init_kind=systemd
  elif [[ -x /sbin/openrc-run ]] && command -v rc-service >/dev/null && command -v rc-update >/dev/null; then
    init_kind=openrc
  else
    die 'Linux with systemd or Alpine/OpenRC is required. Use the upstream installer otherwise.'
  fi
  service_file=$(get_service_file "$SERVICE")
  legacy_file=$(get_service_file "$LEGACY_SERVICE")
}
get_service_file(){
  if [[ "$init_kind" == systemd ]]; then printf '/etc/systemd/system/%s.service\n' "$1"; else printf '/etc/init.d/%s\n' "$1"; fi
}
service(){
  # OpenRC forks the supervisor directly; it must not inherit the install lock.
  local name="${2:-$SERVICE}"
  if [[ "$init_kind" == systemd ]]; then systemctl "$1" "$name.service" 9>&-; else rc-service "$name" "$1" 9>&-; fi
}
service_reload(){
  if [[ "$init_kind" == systemd ]]; then systemctl daemon-reload; fi
}
service_enable(){
  local name="${1:-$SERVICE}"
  if [[ "$init_kind" == systemd ]]; then systemctl enable "$name.service"; else rc-update add "$name" default; fi
}
service_enabled(){
  local name="${1:-$SERVICE}"
  if [[ "$init_kind" == systemd ]]; then
    systemctl is-enabled --quiet "$name.service"
  else
    [[ -L "/etc/runlevels/default/$name" ]]
  fi
}
service_disable(){
  local name="${1:-$SERVICE}"
  if [[ "$init_kind" == systemd ]]; then
    systemctl disable --now "$name.service"
  else
    rc-service --ifstarted "$name" stop 9>&- || return
    if service_enabled "$name"; then rc-update del "$name" default; fi
  fi
}
service_active(){
  local name="${1:-$SERVICE}"
  if [[ "$init_kind" == systemd ]]; then
    systemctl is-active --quiet "$name.service"
  else
    rc-service "$name" status >/dev/null 2>&1
  fi
}
recognize_service_file(){
  local path=$1 binary=$2
  [[ -f "$path" && ! -L "$path" ]] || return 1
  if [[ "$init_kind" == systemd ]]; then
    grep -Fxq -- "ExecStart=$binary run -instance=fable -config=$CONFIG" "$path"
  else
    grep -Fxq -- "command=\"$binary\"" "$path" &&
      grep -Fxq -- "command_args=\"run -instance=fable -config=$CONFIG\"" "$path"
  fi
}
is_present(){ [[ -e "$1" || -L "$1" ]]; }
legacy_present(){
  is_present "$legacy_file" || return 1
  recognize_service_file "$legacy_file" "$LEGACY_BINARY" || die 'An unrecognized fable-cfsm-agent service exists; nothing was changed.'
  [[ -f "$LEGACY_BINARY" && ! -L "$LEGACY_BINARY" ]] || die 'The existing 1.1.5c binary is missing or not a regular file; nothing was changed.'
  [[ -s "$CONFIG" ]] || die 'The existing 1.1.5c configuration is missing; nothing was changed.'
  local expected actual
  case "$(uname -m)" in
    x86_64) expected=0d47b0a9d185d8f3edd067ca705e2ac4c5de2307b280c5c7b30273e46ef80169;;
    arm64|aarch64) expected=e9407c212df1025abcf687e86b2df63488ec5a4120d989414d0d4336a99b3601;;
    *) die 'The existing 1.1.5c architecture is not supported; nothing was changed.';;
  esac
  actual=$(sha256sum "$LEGACY_BINARY") || die 'Cannot verify the existing 1.1.5c binary.'
  [[ "${actual%% *}" == "$expected" ]] || die 'The existing legacy binary is not the published 1.1.5c Fable Agent; nothing was changed.'
}
rollback_step(){
  "$@" || printf 'Rollback step failed: %s\n' "$*" >&2
}
rollback(){
  if ((new_rollback)); then
    if [[ -f "$service_file" ]]; then
      rollback_step service_disable
      if service_active; then
        printf 'Cannot verify that Fable Dog Agent stopped; not restarting another Agent. Inspect both services manually.\n' >&2
        return
      fi
    fi
    if [[ -f "$tmp/previous.bin" ]]; then
      rollback_step install -m 0755 "$tmp/previous.bin" "$BINARY"
    else
      rollback_step rm -f -- "$BINARY"
    fi
    if [[ -f "$tmp/previous.service" ]]; then
      rollback_step cp -p -- "$tmp/previous.service" "$service_file"
      rollback_step service_reload
      if ((new_was_enabled)); then rollback_step service_enable; fi
      if ((new_was_active)); then rollback_step service start; fi
    else
      rollback_step rm -f -- "$service_file"
      rollback_step service_reload
    fi
    rollback_step rm -f -- "$BINARY.new" "$service_file.new"
  fi
  if ((legacy_rollback)); then
    if [[ ! -f "$LEGACY_BINARY" ]]; then rollback_step install -m 0755 "$tmp/legacy.bin" "$LEGACY_BINARY"; fi
    if [[ ! -f "$legacy_file" ]]; then rollback_step cp -p -- "$tmp/legacy.service" "$legacy_file"; fi
    rollback_step service_reload
    if ((legacy_was_enabled)); then rollback_step service_enable "$LEGACY_SERVICE"; fi
    if ((legacy_was_active)); then rollback_step service start "$LEGACY_SERVICE"; fi
  fi
}
finish(){
  local code=$?
  trap - EXIT
  set +e
  if ((code != 0)); then rollback; fi
  [[ -z "$tmp" ]] || rm -rf -- "$tmp"
  exit "$code"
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
description="Fable Dog Agent"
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
Description=Fable Dog Agent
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
  [[ $(id -u) == 0 ]] || die 'Run this operation as root (e.g. sudo bash install-fable-dog-agent.sh).'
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
  [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+d$ ]] || die 'Download the generated installer from a tagged release.'
  for dep in curl sha256sum; do command -v "$dep" >/dev/null || die "$dep is required."; done
  tmp=$(mktemp -d)
  asset="fable-dog-agent-linux-$arch"
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 30 --max-filesize 16384 \
    "$BASE/SHA256SUMS" -o "$tmp/SHA256SUMS"
  [[ $(wc -c < "$tmp/SHA256SUMS") -le 16384 ]] || die 'Release checksum file too large.'
  sum=$(awk -v asset="$asset" '$2 == asset { if (++matches > 1) exit 1; hash=$1 } END { if (matches == 1) print hash }' "$tmp/SHA256SUMS")
  [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || die 'Invalid or missing architecture checksum.'
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 120 --max-filesize 67108864 \
    "$BASE/$asset" -o "$tmp/agent"
  (cd "$tmp" && printf '%s  agent\n' "$sum" | sha256sum -c -)
  chmod 0755 "$tmp/agent"
  [[ $("$tmp/agent" version) == "Fable Dog Agent $VERSION" ]] || die 'Binary and release version disagree.'
  printf 'Verified Fable Dog Agent %s (%s).\n' "$VERSION" "$arch"
}
validate_current_service(){
  if is_present "$service_file"; then
    recognize_service_file "$service_file" "$BINARY" ||
      die 'An unrecognized fable-dog-agent service exists; nothing was changed.'
  fi
}
version_guard(){
  is_present "$BINARY" || return 0
  [[ -x "$BINARY" && ! -L "$BINARY" ]] || die 'The existing fable-dog-agent binary is not a regular executable.'
  local installed
  installed=$("$BINARY" version) || die 'Cannot identify the existing fable-dog-agent binary.'
  installed="${installed#Fable Dog Agent }"
  [[ "$installed" =~ ^[0-9]+\.[0-9]+\.[0-9]+d$ ]] || die 'The existing binary is not a recognized Fable Dog Agent release; refusing to overwrite it.'
  [[ $(printf '%s\n%s\n' "$installed" "$VERSION" | LC_ALL=C sort -V | tail -n1) == "$VERSION" ]] ||
    die "Installed Fable Dog Agent $installed is newer than $VERSION; refusing to downgrade."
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
  local migrating=0 start_new=1 enable_new=1
  if legacy_present; then
    if is_present "$service_file" || is_present "$BINARY"; then
      die 'Both Fable Agent names are installed; inspect the services before attempting migration.'
    fi
    migrating=1
    if service_enabled "$LEGACY_SERVICE"; then legacy_was_enabled=1; fi
    if service_active "$LEGACY_SERVICE"; then legacy_was_active=1; fi
    start_new=$legacy_was_active
    enable_new=$legacy_was_enabled
  fi
  validate_current_service
  version_guard
  download
  install -d -m 0700 "$STATE"
  [[ -s "$CONFIG" ]] || save_new_config
  if [[ -x "$BINARY" ]]; then install -m 0755 "$BINARY" "$tmp/previous.bin"; fi
  if [[ -f "$service_file" ]]; then
    cp -p -- "$service_file" "$tmp/previous.service"
    if service_enabled; then new_was_enabled=1; fi
    if service_active; then new_was_active=1; fi
  fi
  if ((migrating)); then
    install -m 0755 "$LEGACY_BINARY" "$tmp/legacy.bin"
    cp -p -- "$legacy_file" "$tmp/legacy.service"
    legacy_rollback=1
    if ((legacy_was_active)); then service stop "$LEGACY_SERVICE"; fi
    if service_active "$LEGACY_SERVICE"; then die 'The previous Fable Agent did not stop.'; fi
    if ((legacy_was_enabled)); then service_disable "$LEGACY_SERVICE"; fi
  fi
  new_rollback=1
  install -m 0755 "$tmp/agent" "$BINARY.new"
  mv -f -- "$BINARY.new" "$BINARY"
  write_service_file
  service_reload
  if ((enable_new)); then service_enable; fi
  if ((start_new)); then
    if ! { service restart && service_active; }; then
      die 'Fable Dog Agent did not start; restoring the previous installation.'
    fi
  fi
  if ((migrating)); then
    rm -f -- "$legacy_file" "$LEGACY_BINARY"
    service_reload
  fi
  new_rollback=0
  legacy_rollback=0
  echo 'Fable Dog Agent is installed. Automatic updates are off.'
}

uninstall(){
  root_lock
  validate_current_service
  if is_present "$service_file"; then
    if is_present "$legacy_file"; then die 'Both Fable Agent names exist; inspect them before uninstalling.'; fi
    version_guard
    service_disable
    rm -f -- "$service_file" "$BINARY"
  elif legacy_present; then
    service_disable "$LEGACY_SERVICE"
    rm -f -- "$legacy_file" "$LEGACY_BINARY"
  elif is_present "$BINARY"; then
    version_guard
    rm -f -- "$BINARY"
  fi
  service_reload
  echo "Uninstalled only Fable Dog Agent (or its legacy Fable Agent). Configuration and SQLite history remain in $STATE."
}
usage(){
  cat <<'HELP'
bash install-fable-dog-agent.sh [install|update|start|stop|restart|status|logs|uninstall]
  install --url=https://example.net/update --secret=... [--server-id=UUID]
          [--name=NAME] [--user-agent=UA] [--ping-source=IP] [--offline-history=auto|on|off]
  Linux amd64/arm64: systemd or Alpine/OpenRC. Alpine prerequisites:
    apk add --no-cache bash ca-certificates curl coreutils flock
  Use existing node UUID, or omit it to use the site's auto-discovery.
  update migrates the official 1.1.5c installation without changing config/data.
  Stop any separate upstream probe using the same node UUID before installing.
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
