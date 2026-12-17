#!/usr/bin/env bash
# Source template: generated release asset embeds the public Agent version.
set -euo pipefail
readonly VERSION=__FABLE_AGENT_RELEASE_VERSION__
readonly SCRIPT_VERSION='__FABLE_AGENT_SCRIPT_VERSION__'
readonly FABLE_PAIRED_UPGRADE=1
readonly FABLE_PAIRED_UNINSTALL=1
readonly RELEASES="https://github.com/trizomx/Fable-Dog-Monitor/releases/download"
readonly CHANNEL="https://raw.githubusercontent.com/trizomx/Fable-Dog-Monitor/main/agent/updates/stable.txt"
readonly SCRIPT_PATH=/usr/local/bin/fable-dog-agent.sh
readonly SELF="${BASH_SOURCE[0]}"
readonly SERVICE=fable-dog-agent
readonly LEGACY_SERVICE=fable-cfsm-agent
readonly STATE=/var/lib/fable-cfsm-agent
readonly CONFIG="$STATE/agent.conf"
readonly BINARY=/usr/local/bin/fable-dog-agent
readonly LEGACY_BINARY=/usr/local/bin/fable-cfsm-agent
readonly PANEL_OPT_IN="$STATE/panel-upgrade.enabled"
readonly PANEL_RESULT="$STATE/panel-upgrade-result"
readonly UNINSTALL_KEY="$STATE/panel-uninstall.key"
panel_id=''
panel_source=''
panel_target=''
panel_expires=''
panel_scope=''
panel_armed=0
service_file=''
legacy_file=''
init_kind=''
tmp=''
script_tmp=''
screen_active=0
screen_exit=''
screen_enter=''
screen_clear=''
legacy_rollback=0
legacy_was_active=0
legacy_was_enabled=0
new_rollback=0
manager_rollback=0
new_was_active=0
new_was_enabled=0
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

die(){ printf '%s\n' "$*" >&2; exit 1; }
require_host(){
  [[ $(uname -s) == Linux ]] || die '仅支持 Linux；其他系统请使用原版安装方式。'
  if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null; then
    init_kind=systemd
  elif [[ -x /sbin/openrc-run ]] && command -v rc-service >/dev/null && command -v rc-update >/dev/null; then
    init_kind=openrc
  else
    die '此系统没有 systemd 或 Alpine/OpenRC，请使用原版安装方式。'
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
  recognize_service_file "$legacy_file" "$LEGACY_BINARY" || die '发现无法识别的同名旧服务；没有更改任何内容。'
  [[ -s "$CONFIG" ]] || die '旧版 1.1.5c 缺少配置；没有更改任何内容。'
  validate_legacy_binary
}
validate_legacy_binary(){
  [[ -f "$LEGACY_BINARY" && ! -L "$LEGACY_BINARY" ]] || die '旧版 1.1.5c 文件不存在或不是普通文件；已取消。'
  local expected actual
  case "$(uname -m)" in
    x86_64) expected=0d47b0a9d185d8f3edd067ca705e2ac4c5de2307b280c5c7b30273e46ef80169;;
    arm64|aarch64) expected=e9407c212df1025abcf687e86b2df63488ec5a4120d989414d0d4336a99b3601;;
    *) die '不支持现有 1.1.5c 的架构；没有更改任何内容。';;
  esac
  actual=$(sha256sum "$LEGACY_BINARY") || die '无法校验现有 1.1.5c 文件。'
  [[ "${actual%% *}" == "$expected" ]] || die '现有旧文件不是官方发行的 1.1.5c；没有更改任何内容。'
}
rollback_step(){
  "$@" || printf '回滚步骤失败：%s\n' "$*" >&2
}
restore_paired_manager(){
  if [[ ! -f "$tmp/previous-manager" ]]; then
    rm -f -- "$SCRIPT_PATH"
  else
    local backup
    backup=$(mktemp "${SCRIPT_PATH}.rollback.XXXXXX") || return
    if ! cp -p -- "$tmp/previous-manager" "$backup" || ! mv -fT -- "$backup" "$SCRIPT_PATH"; then
      rm -f -- "$backup"
      return 1
    fi
  fi
}
rollback(){
  if ((manager_rollback)); then rollback_step restore_paired_manager; fi
  if ((new_rollback)); then
    if [[ -f "$service_file" ]]; then
      rollback_step service_disable
      if service_active; then
        printf '无法确认新版服务已停止。为了避免重复上报，没有重启旧服务，请手动检查。\n' >&2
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
  if ((screen_active)); then printf '%s' "$screen_exit"; fi
  if ((code != 0)); then rollback; fi
  if ((panel_armed)); then
    if ((code == 0)); then write_panel_outcome finished; else write_panel_outcome failed; fi
  fi
  [[ -z "$script_tmp" ]] || rm -f -- "$script_tmp"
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
    die '未找到系统日志，请先启用 Alpine/OpenRC 的 syslog。'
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
  [[ $(id -u) == 0 ]] || die '请在 root 终端运行，可先用 sudo -i 或 doas -s。'
  command -v flock >/dev/null || die '请先安装 flock。'
  mkdir -p /run/lock
  exec 9>/run/lock/fable-cfsm-agent.lock
  # BusyBox supports non-blocking locks, but not util-linux's -w option.
  # Keep fd 9 open in this shell; the flock child shares its open description.
  local deadline=$((SECONDS + 30)) detail rc
  while :; do
    if detail=$(LC_ALL=C flock -x -n 9 2>&1); then return 0; else rc=$?; fi
    if (( rc != 1 )) || [[ -n "$detail" ]]; then
      die "无法获取 Agent 管理锁（flock 退出码 $rc）${detail:+：$detail}"
    fi
    (( SECONDS < deadline )) || die '另一项 Agent 管理操作仍在运行，请稍后再试。'
    sleep 1 9>&-
  done
}
valid_value(){
  [[ "$2" != *$'\n'* && "$2" != *$'\r'* && "$2" != *'"'* ]] || die "$1 无效：不能包含换行或双引号。"
}
safe_value(){ valid_value "$1" "$2"; printf '%s="%s"\n' "$1" "$2"; }
read_value(){
  local line
  line=$(grep -m1 "^$1=" "$CONFIG" || :)
  line="${line#*=}"; line="${line#\"}"; printf '%s\n' "${line%\"}"
}

use_tmp(){
  if [[ -z "$tmp" ]]; then tmp=$(mktemp -d); fi
}
need_download_tools(){
  local cmd
  for cmd in curl sha256sum; do command -v "$cmd" >/dev/null || die "请先安装 $cmd。"; done
}
download_file(){
  local url=$1 dest=$2 limit=$3 timeout=$4
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time "$timeout" --max-filesize "$limit" \
    "$url" -o "$dest" || die '下载失败，现有文件未替换。'
  [[ $(wc -c < "$dest") -le "$limit" ]] || die '下载文件过大，已取消。'
}
check_file_digest(){
  printf '%s  %s\n' "$1" "$2" | sha256sum -c - >/dev/null 2>&1 || die '下载文件校验失败，现有文件未替换。'
}
agent_arch(){
  case "$(uname -m)" in
    x86_64) printf '%s\n' amd64;;
    arm64|aarch64) printf '%s\n' arm64;;
    *) die '只支持 Linux amd64/arm64，其他架构请使用原版安装方式。';;
  esac
}
valid_agent_version(){ [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+[d-z]$ ]]; }
valid_panel_version(){ [[ "$1" =~ ^(0|[1-9][0-9]{0,3})[.](0|[1-9][0-9]{0,3})[.](0|[1-9][0-9]{0,3})[g-z]$ ]]; }
valid_script_version(){ [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+[d-z]([.][0-9]+)*$ ]]; }
version_at_least(){
  [[ $(printf '%s\n%s\n' "$1" "$2" | LC_ALL=C sort -V | tail -n1) == "$1" ]]
}
download(){
  local version=$1 tag=$2 sum=${3:-} arch asset
  arch=$(agent_arch) || exit 1
  valid_agent_version "$version" || die '请使用正式发布的安装脚本。'
  [[ "$tag" == "agent-v$version" ]] || die 'Agent 版本标签无效。'
  need_download_tools
  use_tmp
  asset="fable-dog-agent-linux-$arch"
  if [[ -z "$sum" ]]; then
    download_file "$RELEASES/$tag/SHA256SUMS" "$tmp/SHA256SUMS" 16384 35
    sum=$(awk -v asset="$asset" '$2 == asset { if (++matches > 1) exit 1; hash=$1 } END { if (matches == 1) print hash }' "$tmp/SHA256SUMS") ||
      die '发行版校验清单无效。'
  fi
  [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || die 'Agent 校验值无效。'
  download_file "$RELEASES/$tag/$asset" "$tmp/agent" 67108864 120
  check_file_digest "$sum" "$tmp/agent"
  chmod 0755 "$tmp/agent"
  [[ $("$tmp/agent" version) == "Fable Dog Agent $version" ]] || die '下载的 Agent 与目标版本不一致。'
  printf '已验证 Agent %s（%s）。\n' "$version" "$arch"
}
read_index_key(){
  awk -v key="$1" '
    index($0, key "=") == 1 { if (++n == 1) value=substr($0,length(key)+2) }
    END { if (n != 1 || value == "") exit 1; print value }
  ' "$tmp/channel"
}
fetch_index(){
  need_download_tools
  use_tmp
  download_file "$CHANNEL" "$tmp/channel" 4096 30
  [[ $(read_index_key schema) == 1 ]] || die '更新索引格式无效。'
}
legacy_or_installed_version(){
  if is_present "$BINARY"; then
    local installed=
    [[ -x "$BINARY" && ! -L "$BINARY" ]] || die '现有 Agent 不是可执行文件，操作已取消。'
    installed=$("$BINARY" version) || die '无法识别当前 Agent 版本。'
    [[ "$installed" == 'Fable Dog Agent '* ]] || die '现有文件不是 Fable Dog Agent，操作已取消。'
    installed="${installed#Fable Dog Agent }"
    valid_agent_version "$installed" || die '现有 Agent 版本无法识别。'
    printf '%s\n' "$installed"
  elif legacy_present; then
    printf '%s\n' 1.1.5c
  fi
}
version_guard(){
  local target=$1 installed
  installed=$(legacy_or_installed_version) || exit 1
  if [[ -n "$installed" ]] && ! version_at_least "$target" "$installed"; then
    die "当前 Agent 是 $installed，高于 $target；不会降级。"
  fi
}
read_script_version(){
  local file=$1
  [[ -f "$file" && ! -L "$file" ]] || return 1
  awk -F"'" '$0 ~ /^readonly SCRIPT_VERSION=\047/ { if (++n == 1) value=$2 } END { if (n != 1) exit 1; print value }' "$file"
}
replace_script(){
  local source=$1 ver=$2
  [[ $(read_script_version "$source") == "$ver" ]] && bash -n "$source" || die '管理脚本版本或语法不符，现有脚本未替换。'
  script_tmp=$(mktemp "${SCRIPT_PATH}.XXXXXX")
  install -m 0755 -- "$source" "$script_tmp"
  mv -fT -- "$script_tmp" "$SCRIPT_PATH"
  script_tmp=''
}
prepare_paired_manager(){
  paired_manager_version=$(read_index_key script_version) || die '索引缺少配套脚本版本，未更新。'
  local tag sum current='' current_sum=''
  tag=$(read_index_key script_tag) || die '索引缺少配套脚本标签，未更新。'
  sum=$(read_index_key script_sha256) || die '索引缺少配套脚本校验值，未更新。'
  [[ "$sum" =~ ^[0-9a-f]{64}$ && ( "$tag" == "agent-v$paired_manager_version" || "$tag" == "agent-script-v$paired_manager_version" ) ]] &&
    valid_script_version "$paired_manager_version" &&
    [[ "$paired_manager_version" == "$1" || "$paired_manager_version" == "$1".* ]] ||
    die '官方索引的 Agent 与管理脚本版本不匹配，未更新。'
  if is_present "$SCRIPT_PATH"; then
    current=$(read_script_version "$SCRIPT_PATH") || die '发现无法识别的同名脚本，未更新。'
    valid_script_version "$current" && version_at_least "$paired_manager_version" "$current" ||
      die '配套管理脚本比本机版本旧或不兼容，未更新。'
    current_sum=$(sha256sum -- "$SCRIPT_PATH")
  fi
  if [[ "$current" == "$paired_manager_version" && "${current_sum%% *}" == "$sum" ]]; then
    paired_manager_path="$SCRIPT_PATH"
  else
    paired_manager_path="$tmp/paired-manager"
    download_file "$RELEASES/$tag/fable-dog-agent.sh" "$paired_manager_path" 65536 45
    check_file_digest "$sum" "$paired_manager_path"
  fi
  [[ $(read_script_version "$paired_manager_path") == "$paired_manager_version" ]] &&
    grep -Fxq -- "readonly VERSION=$1" "$paired_manager_path" &&
    grep -Fxq -- 'readonly FABLE_PAIRED_UPGRADE=1' "$paired_manager_path" &&
    bash -n "$paired_manager_path" ||
    die '已校验的脚本不支持此 Agent 的配套升级，未更换文件。'
}
apply_paired_manager(){
  [[ "$paired_manager_path" != "$SCRIPT_PATH" ]] || return 0
  use_tmp
  if is_present "$SCRIPT_PATH"; then cp -p -- "$SCRIPT_PATH" "$tmp/previous-manager"; fi
  manager_rollback=1
  replace_script "$paired_manager_path" "$paired_manager_version"
}
prepare_install_manager(){
  paired_manager_path=$SELF
  paired_manager_version=$SCRIPT_VERSION
  if is_present "$SCRIPT_PATH"; then
    local current
    current=$(read_script_version "$SCRIPT_PATH") || die '发现无法识别的同名脚本，未更新。'
    valid_script_version "$current" || die '发现无法识别的同名脚本，未更新。'
    if version_at_least "$current" "$SCRIPT_VERSION"; then
      grep -Fxq -- "readonly VERSION=$1" "$SCRIPT_PATH" &&
        grep -Fxq -- 'readonly FABLE_PAIRED_UPGRADE=1' "$SCRIPT_PATH" ||
        die '已有管理脚本对应不同版本，请改用最新安装命令。'
      paired_manager_path=$SCRIPT_PATH
      paired_manager_version=$current
    fi
  fi
}
update_script(){
  root_lock
  local current target tag sum installed
  current=$(read_script_version "$SCRIPT_PATH") || die '未找到已安装管理脚本，请先运行安装。'
  valid_script_version "$current" || die '现有管理脚本版本无效，未替换。'
  printf '当前脚本：%s\n' "$current"
  fetch_index
  target=$(read_index_key script_version) || die '更新索引缺少脚本版本。'
  tag=$(read_index_key script_tag) || die '更新索引缺少脚本标签。'
  sum=$(read_index_key script_sha256) || die '更新索引缺少脚本校验值。'
  valid_script_version "$target" || die '目标脚本版本无效。'
  installed=$(legacy_or_installed_version) || exit 1
  [[ -n "$installed" && ( "$target" == "$installed" || "$target" == "$installed".* ) ]] ||
    die '目标脚本对应不同的 Agent；请用 update-agent 一起更新。'
  [[ "$tag" == "agent-v$target" || "$tag" == "agent-script-v$target" ]] || die '目标脚本标签无效。'
  [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || die '目标脚本校验值无效。'
  printf '目标脚本：%s\n' "$target"
  if [[ "$current" == "$target" ]]; then echo '管理脚本已是目标版本，无需更新。'; return; fi
  version_at_least "$target" "$current" || die '目标脚本版本更旧，未降级。'
  download_file "$RELEASES/$tag/fable-dog-agent.sh" "$tmp/new-script" 65536 45
  check_file_digest "$sum" "$tmp/new-script"
  grep -Fxq -- "readonly VERSION=$installed" "$tmp/new-script" &&
    grep -Fxq -- 'readonly FABLE_PAIRED_UPGRADE=1' "$tmp/new-script" ||
    die '管理脚本与当前 Agent 不匹配，未替换。'
  replace_script "$tmp/new-script" "$target"
  echo '管理脚本已更新，重新运行 fable-dog-agent.sh 即可使用新版。Agent 未改动。'
}
validate_current_service(){
  if is_present "$service_file"; then
    recognize_service_file "$service_file" "$BINARY" ||
      die '发现无法识别的同名服务；没有更改任何内容。'
  fi
}
validate_config_input(){
  [[ "$addr" =~ ^https://[^[:space:]]+/update/?$ ]] || die '请使用现有的 HTTPS /update 地址。'
  [[ -z "$node_id" || "$node_id" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || die '节点 UUID 格式无效。'
  [[ -n "$secret" ]] || die '上报密钥不能为空。'
  [[ "$mode" =~ ^(auto|on|off)$ ]] || die '离线历史模式无效，请选 auto、on 或 off。'
  [[ "$ping" =~ ^[0-9a-fA-F:.]*$ ]] || die '探测来源必须是 IP 地址。'
  [[ ${#name} -le 400 && ${#ua} -le 128 ]] || die '节点名称或 User-Agent 太长。'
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

panel_opted_in(){
  [[ -f "$PANEL_OPT_IN" && ! -L "$PANEL_OPT_IN" ]] &&
    [[ "$(stat -c '%u:%a' "$PANEL_OPT_IN")" == '0:600' ]]
}
panel_in_time(){
  local now
  now=$(date +%s)
  [[ "$now" =~ ^[0-9]{10}$ ]] &&
    (( 10#$panel_expires > 10#$now * 1000 && 10#$panel_expires <= 10#$now * 1000 + 3600000 ))
}
panel_scope_matches(){
  local proof
  proof=$(printf '%s\0%s' "$(read_value WORKER_URL)" "$(read_value SERVER_ID)" | sha256sum) || return 1
  [[ "${proof%% *}" == "$panel_scope" ]]
}
write_panel_outcome(){
  local file
  file=$(mktemp "$STATE/.panel-upgrade-result.XXXXXX") || return 1
  if ! printf '%s %s\n' "$panel_id" "$1" > "$file" || ! mv -fT -- "$file" "$PANEL_RESULT"; then
    rm -f -- "$file"
    return 1
  fi
}
set_panel_permission(){
  if [[ "$1" == off ]]; then rm -f -- "$PANEL_OPT_IN"; return; fi
  local file
  file=$(mktemp "$STATE/.panel-upgrade-enabled.XXXXXX") || return
  if ! chmod 0600 "$file" || ! mv -fT -- "$file" "$PANEL_OPT_IN"; then
    rm -f -- "$file"
    return 1
  fi
}
allow_panel_upgrade(){
  local enabled=$1 installed
  root_lock
  if [[ "$enabled" == off ]]; then
    rm -f -- "$PANEL_OPT_IN"
    echo '已关闭面板触发更新。'
    return
  fi
  [[ "$enabled" == on ]] || die '用法：fable-dog-agent.sh allow-panel-upgrade on|off'
  [[ -s "$CONFIG" && -f "$service_file" && ! -L "$service_file" ]] || die '请先安装官方 Fable Dog Agent 服务。'
  validate_current_service
  installed=$(legacy_or_installed_version) || exit 1
  valid_panel_version "$installed" || die '需要先在本地把管理脚本和 Agent 更新到 1.1.5g 或更高。'
  if [[ "$init_kind" == systemd ]]; then
    [[ -x /usr/bin/systemd-run ]] || die '缺少 systemd-run，无法启用面板更新。'
  else
    [[ -r /etc/alpine-release ]] || die '面板更新仅支持 Linux systemd 或 Alpine OpenRC。'
  fi
  set_panel_permission on
  echo '已允许面板手动触发单次 Agent 更新。不会定时或自动升级。'
}
panel_apply_upgrade(){
  [[ $# == 5 ]] || die '内部更新参数无效。'
  panel_id=$1 panel_source=$2 panel_target=$3 panel_expires=$4 panel_scope=$5
  [[ "$panel_scope" =~ ^[0-9a-f]{64}$ && "$panel_id" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ &&
     "$panel_expires" =~ ^[1-9][0-9]{12}$ ]] &&
    valid_panel_version "$panel_source" && valid_panel_version "$panel_target" &&
    [[ "$panel_source" != "$panel_target" ]] && version_at_least "$panel_target" "$panel_source" ||
    die '内部更新目标无效。'
  # The ordinary fixed-source, hash-verified updater is reused under its lock.
  install_or_update update
}
install_or_update(){
  local op=$1; shift
  local addr='' node_id='' secret='' mode=auto name='' ua='' ping='' noninteractive=0 permission=''
  while [[ $# != 0 ]]; do
    noninteractive=1
    case "$1" in
      --url=*) addr="${1#*=}";;
      --server-id=*) node_id="${1#*=}";;
      --secret=*) secret="${1#*=}";;
      --offline-history=*) mode="${1#*=}";;
      --panel-upgrade=on|--panel-upgrade=off) permission="${1#*=}";;
      --panel-upgrade=*) die '面板更新权限只能是 on 或 off。';;
      --name=*) name="${1#*=}";;
      --user-agent=*) ua="${1#*=}";;
      --ping-source=*) ping="${1#*=}";;
      *) die '参数无法识别，运行 --help 查看用法。';;
    esac
    shift
  done
  [[ "$op" != update || "$noninteractive" == 0 ]] || die '更新保留现有配置，不接受安装参数。'
  root_lock
  if [[ -n "$panel_id" ]]; then
    panel_opted_in || die '本机未授权面板更新。'
    panel_armed=1
    panel_in_time || die '面板更新任务已过期，无更改。'
    panel_scope_matches || die '节点身份已变化，无更改。'
    [[ -s "$CONFIG" && -x "$BINARY" && -f "$service_file" ]] &&
      ! is_present "$legacy_file" && recognize_service_file "$service_file" "$BINARY" &&
      service_active || die '面板更新要求官方 Fable Dog Agent 服务正在运行。'
  fi
  local installed_node
  # A missing config alone must not change permissions of a broken or
  # previously installed service. Migrations and reinstalls preserve them.
  if [[ "$op" == install && -z "$permission" ]] &&
    ! is_present "$CONFIG" && ! is_present "$service_file" && ! is_present "$legacy_file" &&
    ! is_present "$BINARY" && ! is_present "$LEGACY_BINARY"; then
    permission=on
  fi
  if [[ -s "$CONFIG" ]]; then
    if ((noninteractive)); then
      validate_config_input
      installed_node=$(read_value SERVER_ID)
      [[ "$(read_value WORKER_URL)" == "$addr" && ( -z "$node_id" || "$installed_node" == "$node_id" ) ]] ||
        die '此服务已绑定另一个节点，现有配置未改动。'
    fi
  else
    [[ "$op" == install ]] || die '请先安装 Agent。'
    if ((!noninteractive)); then
      [[ -t 0 ]] || die '请传入安装参数，或在终端打开交互菜单。'
      IFS= read -r -p 'HTTPS /update 地址：' addr
      IFS= read -r -p '已有节点 UUID（留空自动发现）：' node_id
      IFS= read -r -s -p '上报密钥：' secret; echo
      IFS= read -r -p '离线历史（auto/on/off）[auto]：' mode
      mode=${mode:-auto}
    fi
    validate_config_input
  fi
  local migrating=0 start_new=1 enable_new=1
  if legacy_present; then
    if is_present "$service_file" || is_present "$BINARY"; then
      die '检测到新旧两个 Agent 服务，请先核对再迁移。'
    fi
    migrating=1
    if service_enabled "$LEGACY_SERVICE"; then legacy_was_enabled=1; fi
    if service_active "$LEGACY_SERVICE"; then legacy_was_active=1; fi
    start_new=$legacy_was_active
    enable_new=$legacy_was_enabled
  fi
  validate_current_service
  # Apply an explicit local denial before the service can be restarted; this
  # remains in force even when the requested installation later fails.
  if [[ "$permission" == off ]]; then set_panel_permission off; fi
  local installed target=$VERSION tag sum='' arch paired_manager_version='' paired_manager_path=''
  tag="agent-v$target"
  if [[ "$op" == update ]]; then
    installed=$(legacy_or_installed_version) || exit 1
    [[ -n "$installed" ]] || die 'Agent 尚未安装，无法更新。'
    printf '当前 Agent：%s\n' "$installed"
    fetch_index
    target=$(read_index_key agent_version) || die '更新索引缺少 Agent 版本。'
    tag=$(read_index_key agent_tag) || die '更新索引缺少 Agent 标签。'
    valid_agent_version "$target" && [[ "$tag" == "agent-v$target" ]] || die '目标 Agent 版本或标签无效。'
    arch=$(agent_arch) || exit 1
    sum=$(read_index_key "agent_${arch}_sha256") || die '更新索引缺少 Agent 校验值。'
    [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || die '目标 Agent 校验值无效。'
    printf '目标 Agent：%s\n' "$target"
    if [[ -n "$panel_id" && ( "$installed" != "$panel_source" || "$target" != "$panel_target" ) ]]; then
      die '运行版本或官方索引与面板任务不一致，无更改。'
    fi
    version_guard "$target"
    prepare_paired_manager "$target"
    if [[ "$installed" == "$target" ]]; then
      if [[ "$paired_manager_path" == "$SCRIPT_PATH" ]]; then
        echo 'Agent 和管理脚本均已是目标版本，无需更新。'
      else
        apply_paired_manager
        manager_rollback=0
        echo 'Agent 已是目标版本，仅补齐配套管理脚本。没有重启 Agent。'
      fi
      return
    fi
    if ((!migrating)); then
      start_new=0; enable_new=0
      if service_active; then start_new=1; fi
      if service_enabled; then enable_new=1; fi
    fi
  fi
  version_guard "$target"
  if [[ "$op" == install ]]; then prepare_install_manager "$target"; fi
  # Rerunning the generated command also installs the manager without an
  # unnecessary restart when this exact binary and service are already present.
  if [[ "$op" == install && -f "$service_file" && $(legacy_or_installed_version) == "$target" ]]; then
    apply_paired_manager
    if [[ "$permission" == on ]]; then set_panel_permission on; fi
    manager_rollback=0
    echo 'Agent 已安装。可以运行 fable-dog-agent.sh 管理。'
    return
  fi
  download "$target" "$tag" "$sum"
  if [[ -n "$panel_id" ]]; then
    panel_opted_in && panel_in_time && panel_scope_matches && ((start_new)) && service_active ||
      die '面板更新已禁用、过期、节点身份变化或服务已停止，无更改。'
  fi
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
    if service_active "$LEGACY_SERVICE"; then die '旧版服务未停止，迁移已取消。'; fi
    if ((legacy_was_enabled)); then service_disable "$LEGACY_SERVICE"; fi
  fi
  new_rollback=1
  apply_paired_manager
  install -m 0755 "$tmp/agent" "$BINARY.new"
  mv -f -- "$BINARY.new" "$BINARY"
  write_service_file
  service_reload
  if ((enable_new)); then service_enable; fi
  if ((start_new)); then
    if ! { service restart && service_active; }; then
      die '新版 Agent 启动失败，正在还原旧安装。'
    fi
  fi
  if ((migrating)); then
    rm -f -- "$legacy_file" "$LEGACY_BINARY"
    service_reload
  fi
  if [[ "$op" == install && "$permission" == on ]]; then set_panel_permission on; fi
  new_rollback=0
  legacy_rollback=0
  manager_rollback=0
  if [[ "$op" == update ]]; then
    echo 'Agent 和配套管理脚本已更新。节点配置和历史未改动。'
  else
    echo '安装成功。运行 fable-dog-agent.sh 即可管理；不会定时更新。'
  fi
}

uninstall(){
  root_lock
  validate_current_service
  if is_present "$service_file"; then
    if is_present "$legacy_file"; then die '检测到新旧两个 Agent 服务，请先核对再卸载。'; fi
    legacy_or_installed_version >/dev/null
    service_disable
    rm -f -- "$service_file" "$BINARY"
  elif legacy_present; then
    service_disable "$LEGACY_SERVICE"
    rm -f -- "$legacy_file" "$LEGACY_BINARY"
  elif is_present "$BINARY"; then
    legacy_or_installed_version >/dev/null
    rm -f -- "$BINARY"
  fi
  service_reload
  rm -f -- "$PANEL_OPT_IN" "$PANEL_RESULT" "$STATE/panel-upgrade-job.json" "$UNINSTALL_KEY"
  echo "Agent 已卸载。管理脚本、节点配置和 SQLite 历史仍保留（数据目录：$STATE）。"
}
validate_purge_state(){
  if is_present "$STATE"; then
    [[ -d "$STATE" && ! -L "$STATE" && "$(realpath -e -- "$STATE")" == "$STATE" ]] ||
      die '数据目录不是标准路径或是符号链接，拒绝彻底删除。'
    # This also detects bind mounts on the same filesystem, which rm alone cannot distinguish.
    awk -v path="$STATE" '$5 == path || index($5, path "/") == 1 { found = 1 } END { exit found ? 1 : 0 }' /proc/self/mountinfo ||
      die '数据目录存在挂载点或无法检查，拒绝彻底删除。'
  fi
}
purge_installation(){
  local confirm ver file
  local -a script_leftovers=()
  [[ -t 0 ]] || die '彻底删除必须在本机交互终端中确认。'
  printf '%s\n' '将永久删除本机 Fable Dog Agent、管理脚本、节点配置和 SQLite 等本地数据。面板记录及已上报历史不受影响。'
  printf '输入 DELETE 确认彻底删除：'
  if ! IFS= read -r confirm || [[ "$confirm" != DELETE ]]; then
    echo '已取消彻底删除。'
    return 3
  fi
  root_lock
  validate_purge_state
  validate_current_service
  if is_present "$legacy_file"; then
    recognize_service_file "$legacy_file" "$LEGACY_BINARY" ||
      die '发现无法识别的同名旧服务；没有更改任何内容。'
  fi
  if is_present "$BINARY"; then legacy_or_installed_version >/dev/null; fi
  if is_present "$LEGACY_BINARY"; then validate_legacy_binary; fi
  if is_present "$SCRIPT_PATH"; then
    ver=$(read_script_version "$SCRIPT_PATH") && valid_script_version "$ver" ||
      die '发现无法识别的同名脚本；没有更改任何内容。'
  fi
  for file in "$SCRIPT_PATH".?????? "$SCRIPT_PATH".rollback.??????; do
    if ver=$(read_script_version "$file") && valid_script_version "$ver"; then script_leftovers+=("$file"); fi
  done
  if ! is_present "$service_file" && service_active; then die '检测到未受安装脚本管理的活动服务，未删除。'; fi
  if ! is_present "$legacy_file" && service_active "$LEGACY_SERVICE"; then die '检测到未受安装脚本管理的旧服务，未删除。'; fi
  if is_present "$service_file"; then
    service_disable || die '无法停止并注销 Agent 服务，未删除文件和数据。'
  fi
  if is_present "$legacy_file"; then
    service_disable "$LEGACY_SERVICE" || die '无法停止并注销旧版 Agent 服务，未删除文件和数据。'
  fi
  if service_active || service_active "$LEGACY_SERVICE"; then die 'Agent 仍在运行，未删除文件和数据。'; fi
  validate_purge_state
  rm -f -- "$service_file" "$legacy_file" "$service_file.new" "$BINARY" "$LEGACY_BINARY" "$BINARY.new"
  service_reload
  rm -rf --one-file-system -- "$STATE"
  rm -f -- "$SCRIPT_PATH" "${script_leftovers[@]}"
  echo '已彻底删除本机 Fable Dog Agent、管理脚本和数据。'
}
allow_panel_uninstall(){
  local enabled=$1 key file
  root_lock
  case "$enabled" in
    off) rm -f -- "$UNINSTALL_KEY"; echo '已关闭面板卸载权限。'; return;;
    on) ;;
    *) die '用法：fable-dog-agent.sh allow-panel-uninstall on|off';;
  esac
  [[ -s "$CONFIG" && -f "$service_file" && ! -L "$service_file" ]] || die '请先安装官方 Fable Dog Agent 服务。'
  validate_current_service
  validate_purge_state
  ! is_present "$legacy_file" || die '此安装仍有旧版服务，请先完成迁移。'
  if is_present "$UNINSTALL_KEY"; then
    [[ -f "$UNINSTALL_KEY" && ! -L "$UNINSTALL_KEY" && "$(stat -c '%u:%a' "$UNINSTALL_KEY")" == 0:600 ]] ||
      die '卸载配对文件不安全，拒绝读取。'
    key=$(<"$UNINSTALL_KEY")
  else
    key=$(od -An -N32 -tx1 /dev/urandom | tr -d '[:space:]') || die '无法生成卸载配对码。'
    [[ "$key" =~ ^[a-f0-9]{64}$ ]] || die '无法生成卸载配对码。'
    file=$(mktemp "$STATE/.panel-uninstall-key.XXXXXX")
    if ! printf '%s\n' "$key" > "$file" || ! chmod 0600 "$file" || ! mv -fT -- "$file" "$UNINSTALL_KEY"; then
      rm -f -- "$file"
      die '无法保存卸载配对码。'
    fi
  fi
  [[ "$key" =~ ^[a-f0-9]{64}$ ]] || die '卸载配对码无效，请先关闭再启用。'
  printf '%s\n%s\n' '在后台此节点的远程卸载区配对一次。配对码不能共享。' "$key"
}

panel_uninstall(){
  local mode=${1:-} expected=${2:-} actual key file ver
  local -a script_leftovers=()
  [[ $# == 2 && "$expected" =~ ^[a-f0-9]{64}$ && ( "$mode" == keep || "$mode" == purge ) ]] ||
    die '无效的 Agent 卸载请求。'
  root_lock
  validate_purge_state
  validate_current_service
  [[ -f "$service_file" && ! -L "$service_file" && -f "$BINARY" && ! -L "$BINARY" ]] ||
    die '无法确认目标安装，未卸载。'
  if is_present "$legacy_file" || is_present "$LEGACY_BINARY" || service_active "$LEGACY_SERVICE"; then
    die '发现共用配置的旧版 Agent，未卸载。'
  fi
  [[ -f "$CONFIG" && ! -L "$CONFIG" && "$(stat -c '%u:%a' "$CONFIG")" == 0:600 &&
     -f "$UNINSTALL_KEY" && ! -L "$UNINSTALL_KEY" && "$(stat -c '%u:%a' "$UNINSTALL_KEY")" == 0:600 ]] ||
    die '目标安装或卸载权限已变更，未卸载。'
  key=$(<"$UNINSTALL_KEY")
  [[ "$key" =~ ^[a-f0-9]{64}$ ]] || die '卸载配对码已无效。'
  actual=$(printf '%s\0%s\0%s' "$(read_value WORKER_URL)" "$(read_value SERVER_ID)" "$key" | sha256sum) ||
    die '无法验证此 Agent 安装。'
  [[ "${actual%% *}" == "$expected" ]] || die '目标安装或卸载权限已变更，未卸载。'
  legacy_or_installed_version >/dev/null
  if [[ "$mode" == purge ]]; then
    ver=$(read_script_version "$SCRIPT_PATH") && valid_script_version "$ver" ||
      die '发现无法识别的同名脚本，未卸载。'
    for file in "$SCRIPT_PATH".?????? "$SCRIPT_PATH".rollback.??????; do
      if ver=$(read_script_version "$file") && valid_script_version "$ver"; then script_leftovers+=("$file"); fi
    done
  fi
  service_disable || die '无法停止并注销 Agent 服务。'
  if service_active || service_enabled; then die 'Agent 仍在运行或注册，未删除文件和数据。'; fi
  validate_purge_state
  rm -f -- "$service_file" "$BINARY" "$service_file.new" "$BINARY.new"
  service_reload
  if [[ "$mode" == purge ]]; then
    rm -rf --one-file-system -- "$STATE"
    rm -f -- "$SCRIPT_PATH" "${script_leftovers[@]}"
    ! is_present "$STATE" && ! is_present "$SCRIPT_PATH" || die '仍有 Agent 文件未删除。'
  else
    rm -f -- "$PANEL_OPT_IN" "$PANEL_RESULT" "$STATE/panel-upgrade-job.json" "$UNINSTALL_KEY"
  fi
  ! is_present "$service_file" && ! is_present "$BINARY" && ! service_active && ! service_enabled ||
    die '未能确认 Agent 彻底停止。'
}
usage(){
  cat <<'HELP'
用法：fable-dog-agent.sh [install|update-script|update-agent|status|start|stop|restart|logs|uninstall|purge]
  不带参数打开中文管理菜单。update 兼容旧写法，等同 update-agent。
  install --url=https://example.net/update --secret=… [--server-id=UUID]
          [--name=名称] [--user-agent=UA] [--ping-source=IP] [--offline-history=auto|on|off]
  支持 Linux amd64/arm64：systemd 或 Alpine/OpenRC。Alpine 如缺依赖，先执行：
    apk add --no-cache bash ca-certificates curl coreutils
  安装成功会保留 /usr/local/bin/fable-dog-agent.sh。更新 Agent 时会同时切换配套管理脚本；也可单独更新兼容脚本。
  install --panel-upgrade=off：新装默认允许面板手动更新，可用此参数禁止。
  allow-panel-upgrade on|off：在本机更改权限，不影响定时更新（不会启用）。
  allow-panel-uninstall on|off：单独启用/关闭面板卸载；启用时显示配对码。
  uninstall：卸载 Agent，保留配置、SQLite 历史和管理脚本。
  purge：彻底删除本机 Agent、管理脚本和数据，需输入 DELETE 确认。
HELP
}
show_status(){
  require_host
  local version
  version=$(legacy_or_installed_version) || exit 1
  printf '管理脚本版本：%s\nAgent 版本：%s\n' "$SCRIPT_VERSION" "${version:-未安装}"
  if [[ -z "$version" ]]; then return 1; fi
  local name=$SERVICE
  if [[ "$version" == 1.1.5c ]]; then name=$LEGACY_SERVICE; fi
  if service_active "$name"; then echo '服务状态：运行中'; else echo '服务状态：未运行'; return 1; fi
}
interactive_menu(){
  local choice operation code
  if [[ -t 0 && -t 1 && -n "${TERM:-}" && "$TERM" != dumb ]] && command -v tput >/dev/null; then
    if screen_enter=$(tput smcup 2>/dev/null) && screen_exit=$(tput rmcup 2>/dev/null) &&
       screen_clear=$(tput cup 0 0 2>/dev/null && tput ed 2>/dev/null) &&
       [[ -n "$screen_enter" && -n "$screen_exit" && -n "$screen_clear" ]]; then
      # tput clear can send CSI 3 J (erase scrollback). Clear only the visible
      # alternate screen, even on terminals sharing both buffers' scrollback.
      screen_active=1
      printf '%s' "$screen_enter"
    fi
  fi
  while :; do
    if ((screen_active)); then printf '%s' "$screen_clear"; fi
    printf '%s\n' 'Fable Dog Agent 管理面板' '──────────────────────────' \
      '1) 安装 Agent' '2) 更新管理脚本' '3) 更新 Agent' '4) 查看状态' \
      '5) 启动服务' '6) 停止服务' '7) 重启服务' '8) 查看日志' '9) 卸载 Agent（保留数据）' '10) 彻底删除（清除本机数据）' '0) 退出'
    printf '请选择 [0-10]：'
    IFS= read -r choice || return 0
    case "$choice" in
      1) operation=install;; 2) operation=update-script;; 3) operation=update-agent;;
      4) operation=status;; 5) operation=start;; 6) operation=stop;; 7) operation=restart;;
      8) operation=logs;; 9) operation=uninstall;; 10) operation=purge;; 0) return 0;;
      *) operation='';;
    esac
    if ((screen_active)); then printf '%s' "$screen_clear"; fi
    if [[ -n "$operation" ]]; then
      if [[ "$operation" == uninstall ]]; then
        printf '卸载服务会保留配置、历史和管理脚本。确定？[y/N] '
        IFS= read -r choice || return 0
        case "$choice" in y|Y|yes|YES) ;; *) operation=''; echo '已取消卸载。';; esac
      fi
      if [[ -n "$operation" ]]; then
        if bash "$SELF" "$operation"; then
          if [[ "$operation" == purge ]]; then
            if ((screen_active)); then
              printf '\n按回车退出：'
              IFS= read -r choice || :
            fi
            return 0
          fi
        else
          code=$?
          if [[ "$operation" != purge || "$code" != 3 ]]; then printf '\n操作未成功（退出码 %s）。\n' "$code"; fi
        fi
      fi
    else
      echo '请选择菜单中已有的数字。'
    fi
    printf '\n按回车返回菜单，输入 0 退出：'
    IFS= read -r choice || return 0
    if [[ "$choice" == 0 ]]; then return 0; fi
  done
}
if [[ $# == 0 ]]; then interactive_menu; exit 0; fi
op=$1; shift
case "$op" in
  install) install_or_update install "$@";;
  update|update-agent) install_or_update update "$@";;
  update-script) [[ $# == 0 ]] || die '更新管理脚本不接受参数。'; update_script;;
  allow-panel-upgrade) [[ $# == 1 ]] || die '用法：fable-dog-agent.sh allow-panel-upgrade on|off'; allow_panel_upgrade "$1";;
  __panel-apply-upgrade) panel_apply_upgrade "$@";;
  allow-panel-uninstall) [[ $# == 1 ]] || die '用法：fable-dog-agent.sh allow-panel-uninstall on|off'; allow_panel_uninstall "$1";;
  __panel-uninstall) panel_uninstall "$@";;
  start|stop|restart)
    [[ $# == 0 ]] || die '此操作不接受参数。'
    root_lock
    [[ -f "$service_file" ]] || die '未找到 Agent 服务。请先安装或手动迁移旧版。'
    validate_current_service
    service "$op" || die '服务操作失败，请查看状态或日志。'
    case "$op" in start) echo '服务已启动。';; stop) echo '服务已停止。';; restart) echo '服务已重启。';; esac;;
  status) [[ $# == 0 ]] || die '此操作不接受参数。'; show_status;;
  logs) [[ $# == 0 ]] || die '此操作不接受参数。'; require_host; service_logs;;
  uninstall) [[ $# == 0 ]] || die '此操作不接受参数。'; uninstall;;
  purge) [[ $# == 0 ]] || die '此操作不接受参数。'; purge_installation;;
  help|--help|-h) usage;;
  *) usage; exit 1;;
esac
