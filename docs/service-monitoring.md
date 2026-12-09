# 服务监控

本版聚焦于节点延迟，不发布 HTTP 服务检查、在线率、证书提醒或独立的公开服务页面。后台配置、接口兼容和前台延迟图的行为见 [节点延迟监控](monitor-latency.md)。

### NextTrace（MTR）延迟

在「监控 → 新建监控」中选择 **NextTrace (MTR)**。协议可选 TCP（默认）、ICMP 或 UDP；TCP、UDP 可填域名/IP，端口分别默认 443、33494，也可填写自定义端口（IPv6 带端口时使用 `[地址]:端口`）。只对自有或明确授权的目的地启用。

Fable Dog Agent 1.1.5l 起，使用管理脚本安装的 Linux amd64/arm64 节点在首次执行该任务时，会优先复用管理员提供的 `/usr/local/bin/nexttrace` 或 `/usr/bin/nexttrace`；缺少时才从 [NextTrace 官方发行版](https://github.com/nxtrace/NTrace-core/releases/tag/v1.7.7) 下载对应架构的固定版本，核对 SHA-256 后安装到 Agent 数据目录。不会执行远程安装脚本、覆盖系统已有 NextTrace 或提升权限。无 NextTrace 任务时不会下载；下载失败会限速重试。Agent 的运行账户仍须具备探测权限。1.1.5k 及更早的发行包继续运行原有任务，不接收 NextTrace 任务。

只使用目标 IP 在终点那一跳的平均 RTT，沿用普通延迟图，不上传路径、跳点 IP 或丢包率。无终点回应、超时或探测工具不可用时不产生延迟点，不拿途中跳点的延迟代替。TCP 的目标端口若返回 RST，意味着路径有回应，并不保证服务监听或能建立连接；需要验证端口服务时仍用 TCPing。全程只探测一个经过现有公网目标校验并固定下来的地址；禁用反查、地理查询和 MPLS 元数据，重复探测次数与整次运行时间均有上限。
