# Fable Dog Agent

本目录基于 [huilang-me/cfsm-agent v1.1.5](https://github.com/huilang-me/cfsm-agent/tree/25ca85e)，保留上游 MIT 许可。这里的发布和后台主题版本相互独立。

## 安装与管理

- [发行版 1.1.5s](https://github.com/trizomx/Fable-Dog-Monitor/releases/tag/agent-v1.1.5s)
- [管理脚本 1.1.5s](https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v1.1.5s/fable-dog-agent.sh)
- [SHA-256 校验值](https://github.com/trizomx/Fable-Dog-Monitor/releases/download/agent-v1.1.5s/SHA256SUMS)

支持 Linux amd64 / arm64 的 systemd 或 Alpine/OpenRC。推荐在后台复制固定版本的安装命令，在 root 终端执行。Alpine 未安装依赖时先运行 `apk add --no-cache bash ca-certificates curl coreutils`。其他系统、架构和普通用户安装仍使用原版入口。

安装后直接运行 `fable-dog-agent.sh` 即可打开中文管理面板；默认从 `/usr/local/bin` 找到它。正常终端在备用屏幕显示，退出或中断恢复原画面。没有终端能力时回退为普通文本；带参数（例如 `fable-dog-agent.sh status`）不进入备用屏幕。

「更新 Agent」会校验同一官方索引里的 Agent 和配套脚本后一起切换；两个组件都无需更新时不重启。也可单独安装与当前 Agent 兼容的脚本修订版。版本不匹配时拒绝更新，切换失败会尝试同时还原两项。旧版 1.1.5c 的标准安装会先停旧服务再迁移，1.1.5d 继续使用相同服务名；新版本启动失败会尝试还原。若另外运行原版探针，请避免使用同一 UUID 同时上报。

卸载只删除 Agent 二进制和服务，保留管理脚本、节点配置和 SQLite 历史。历史仍默认不写盘；后台按节点开启，或本地用 `--offline-history=on` 开启，本地 `off` 优先。没有自动更新。

管理脚本 1.1.5k.1 增加「彻底删除」：选择菜单 10，或在节点终端以 root 运行 `fable-dog-agent.sh purge`，输入 `DELETE` 确认。它先停止并注销本安装管理的服务，再删除 Agent、已安装管理脚本及本地配置、SQLite 历史和流量统计。不会删除面板节点、已上报历史、系统日志、手动备份或另装的原版 `cf-probe`。普通 `uninstall` 仍保留配置、历史和管理脚本。

从 1.1.5j 起可在后台试迁和下发同部署的上报地址，详见[迁移说明](../docs/agent-endpoint-migration.md)。

从 1.1.5l 起，官方脚本安装的 Linux 节点首次运行 NextTrace 监控任务时会检测依赖，缺少才按需下载固定版本，校验后存到 Agent 数据目录。详见[监控说明](../docs/service-monitoring.md#nexttracemtr延迟)。

从 1.1.5r 起，Linux Agent 可在后台支持并启用分批存储、且节点允许离线补报时，恢复后补报监控结果。普通指标继续沿用现有补报逻辑。详见[监控分批落库](../docs/monitor-packed-preview.md)。

从 1.1.5s 起，后台支持同帧补报时，Agent 可在正常指标上报里捎带监控结果；后台不支持时仍走原路径。升级后台后可少量升级 Agent 验证，不会自动替节点更新。

## 发布和独立更新索引

1. 联合发行：更新 `agent/VERSION` 和 `agent/SCRIPT_VERSION`，运行 `agent/scripts/build-fable-linux-release.sh /absolute/output`。GitHub Actions 从 main 的触发提交构建固定标签，不能覆盖旧资产。
2. 确认新标签的脚本与两个架构二进制可从公开固定链接下载、SHA-256 与产物一致。然后才把 `agent-channel.txt` 安装到 `agent/updates/stable.txt`，并更新后台短链接固定的脚本 SHA-256。已安装的管理脚本只看这一专用小索引，不使用整个仓库的 `releases/latest`。
3. 只发布管理脚本时可仅递增 `agent/SCRIPT_VERSION`（例如 `1.1.5e.1`）。运行 `agent/scripts/build-fable-script-release.sh /absolute/output`，将 `fable-dog-agent.sh` 作为固定 `agent-script-v1.1.5e.1` 发行附件，验证可下载后仅更新索引的 `script_*` 字段。不要更改 `agent_*` 字段或覆盖既有资产。

索引是严格的键值文本，不作为 shell 执行。Agent 与管理脚本下载只允许 HTTPS，使用专用索引里各自固化的 SHA-256；待切换的后台脚本也有自己的固定 SHA-256。

## 从面板手动触发一次 Agent 更新（1.1.5h 起）

仅适用于通过本项目固定管理脚本安装的 Linux systemd / Alpine OpenRC 服务。旧节点需先在本地将**管理脚本**和 **Agent** 用新版安装命令一起迁移到 1.1.5h 或更高；然后如需给旧节点开启授权，以 root 运行：

```sh
fable-dog-agent.sh allow-panel-upgrade on
```

从管理脚本 1.1.5h 起，新安装默认允许面板手动触发。安装时勾选「禁止面板更新」，或手动传入 `--panel-upgrade=off`，可以在节点本地关闭；后台不能覆盖。已有节点未明确指定参数时保持原权限，更新脚本或 Agent 本身都不修改该设置。关闭时不查询更新任务；以 root 运行 `fable-dog-agent.sh allow-panel-upgrade off` 可撤销后续任务授权。卸载也会撤销。已进入替换/重启的任务不会被强制打断。授权不是开启自动升级：只有管理员明确对这个节点下发一个尚未过期的任务，Agent 才会尝试一次。约每 60 秒检查已授权节点的任务，旧 Worker 不支持时退避 30 分钟。

任务只能指定一个比运行版本更新、与官方更新索引严格相同的版本，不能指定 URL、命令或文件路径。节点仍从本项目 GitHub 固定渠道下载并校验二进制的 SHA-256。脚本在替换前重新检查本机授权、任务有效期和节点身份，用现有服务更新和回滚逻辑，同时验证和更换配套管理脚本，不改节点配置或 SQLite 历史。新目标进程运行并收到普通指标上报回执以后才报告成功；如果新进程没有恢复、网络中断或没有回执，失败/超时状态不会被当作成功。

## 1.1.5t 发布交接

这一提交只准备联合发行标签，**不提前切换** stable 索引或后台安装短链接。后台先部署通过复核、默认不启用 D1 白名单的版本，确认旧 Agent 和旧读写链路正常。然后只在该后台版本已部署、Agent 源码获批后，把这两个版本文件随经核对的 Agent 源码推到 main。Release Fable Dog Agent 工作流从该提交构建 agent-v1.1.5t，分别构建 Linux amd64 和 arm64，创建配套脚本、agent-channel.txt、agent-index.json、SHA256SUMS 与许可文件。管理脚本版本与 Agent 同为 1.1.5t；不要另发同号脚本标签。

本地重复构建顺序：

    (cd agent && go test ./internal/cfprobe -run 'OfflineHistory|FableRelease|ParseUpdateVersion|ServiceMonitor|MonitorInline|MonitorDirect|AgentUpgrade')
    agent/scripts/build-fable-linux-release.sh /tmp/fable-1.1.5t
    (cd /tmp/fable-1.1.5t && sha256sum -c SHA256SUMS)
    /tmp/fable-1.1.5t/fable-dog-agent-linux-amd64 version
    bash -n /tmp/fable-1.1.5t/fable-dog-agent.sh
    bash /tmp/fable-1.1.5t/fable-dog-agent.sh --help
    python3 agent/scripts/test-fable-menu-pty.py /tmp/fable-1.1.5t/fable-dog-agent.sh

还需用本地后台完整 Worker bundle 运行 scripts/test-monitor-direct-local.mjs，并运行 scripts/test-monitor-agent-local.mjs 的普通与 inline 两种模式。GitHub Actions 使用 test-fetch-fable-1.1.5c.sh 取得固定旧版夹具，执行 test-fable-linux-installer.sh 和一次隔离 Alpine/OpenRC 启停检查；不要把本地 shell 测试当作实际 OpenRC 检查。

工作流成功后，重新从公开固定标签下载 SHA256SUMS、agent-channel.txt、agent-index.json、Linux 两个架构二进制和管理脚本；核实发布记录的目标源码提交、完整附件列表、脚本和两个架构 SHA-256。再提交独立的激活提交：将**已发布且校验过**的 agent-channel.txt 原样复制到 agent/updates/stable.txt，同时在 src/shared/fableAgentRelease.js 更新 Agent/脚本版本 pin 为 1.1.5t，安装脚本 SHA-256 使用该标签公开附件的独立校验值。不要把本地测试构建哈希冒充公开工作流产物。

激活提交部署后核对服务器看到的新索引、后台安装指向 agent-v1.1.5t、线上 /agent/install 下发的有效脚本与固定 SHA-256。实际启用 D1 仍是另一项独立灰度动作，按 ../docs/monitor-direct-d1-rollout.md 操作。未核对公开附件、校验或复核失败时，停止发布流程，保持原 stable 版本和后台安装 pin。

## 1.1.5u 发布交接

1. 先部署与独立复核通过的后台。1.1.5t 及更早版本不会自动分配新的 D1 区段；既有归属和补报保留。可在后台「高级设置 → 监控历史存储」检查自动分配和停用状态。
2. 本提交只触发联合发行 `agent-v1.1.5u`，不切换 `agent/updates/stable.txt` 或后台安装脚本 pin，也不额外发布同号独立脚本标签。测试和构建：

       (cd agent && go test ./internal/cfprobe -run 'OfflineHistory|FableRelease|ParseUpdateVersion|ServiceMonitor|MonitorInline|MonitorDirect|AgentUpgrade')
       node scripts/test-monitor-direct-auto-local.mjs /absolute/path/to/worker/index.js
       node scripts/test-monitor-direct-local.mjs /absolute/path/to/worker/index.js
       agent/scripts/build-fable-linux-release.sh /tmp/fable-1.1.5u
       (cd /tmp/fable-1.1.5u && sha256sum -c SHA256SUMS)
       /tmp/fable-1.1.5u/fable-dog-agent-linux-amd64 version
       bash -n /tmp/fable-1.1.5u/fable-dog-agent.sh
       bash /tmp/fable-1.1.5u/fable-dog-agent.sh --help
       python3 agent/scripts/test-fable-menu-pty.py /tmp/fable-1.1.5u/fable-dog-agent.sh

3. 等待发行工作流完成，确认标签指向审核过的提交，公开下载脚本、两个 Linux 架构二进制、索引与 SHA256SUMS，按公开文件逐项核验。另提交经验证的 `agent-channel.txt` 原样内容到 `agent/updates/stable.txt`，更新 `src/shared/fableAgentRelease.js` 的 Agent/脚本版本与独立核验的脚本 SHA-256。不要把本地产物哈希当成公开附件哈希。
4. 激活后核对线上标准安装入口、脚本 SHA-256 和 stable 索引，再按现有流程手动升级节点。新 Agent 仅真实完成本地 SQLite 写入并满足任务条件才会自动接入 D1；不会替现有节点自动升级。需停用或降级时按[自动 D1 说明](../docs/monitor-direct-d1-rollout.md)执行未来回退及补报。
