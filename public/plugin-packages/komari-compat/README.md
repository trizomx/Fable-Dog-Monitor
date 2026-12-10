# Komari 节点兼容接口

安装后默认关闭。后台「插件」→「…」→「设置」可配置 IPv4 / IPv6 白名单（支持 CIDR，最多 64 条），或明确选择「不限制来源 IP」；再将插件打开。白名单模式留空拒绝访问，禁用或卸载返回 JSON 404。旧配置和新安装默认沿用白名单模式。

地址：`GET /compat/komari/api/nodes`。仅兼容 [Komari 1.6.2 节点列表](https://github.com/komari-monitor/komari/blob/ae1ae2a2e2df78dfdc262639f6d20734fd9dacbb/web/rpc/jsonrpc/public.go#L48-L68) 的 JSON 契约，不创建 `/api/nodes`，不提供实时数据、历史记录或 Agent 协议。调用方可填写完整接口 URL；支持带路径 Base URL、并在其后拼接 `/api/nodes` 的客户端可填 `https://你的域名/compat/komari`。始终从域名根目录读取 `/api/nodes` 的客户端不能直接使用。

成功响应为 `{"status":"success","message":"","data":[...]}`，没有可见节点时为 `[]`。保留 [公开节点字段](https://github.com/komari-monitor/komari/blob/ae1ae2a2e2df78dfdc262639f6d20734fd9dacbb/database/models/models.go#L11-L45)，未采集、未配置或不允许展示的数据用 `null`，真实的 0 不替换：

- 已映射：`uuid`、`name`、`cpu_name`、`arch`、`cpu_cores`（逻辑核心） 、`os`、`kernel_version`、`gpu_name`、`region`（旗帜）、`mem_total`、`swap_total`、`disk_total`、`weight`（排序）、`group`、`tags`（分号分隔）、`hidden`（固定 false）、`created_at`。
- 按站点显示设置提供：`price`、`billing_cycle`、`auto_renewal`、`currency`、`expired_at`、`traffic_limit`、`traffic_limit_type`。
- 未采集：`virtualization`、`cpu_physical_cores`、`public_remark`、`updated_at`。
- 容量和流量上限为字节；日期为 UTC ISO 8601；账单周期用近似天数 30 / 90 / 180 / 365 / 730 / 1095 / 1460 / 1825 表示，不影响 Fable 的续费日期。流量统计方式映射 `total → sum`、`ul → up`、`dl → down`、`max → max`。

仅导出公开节点，不返回私有备注、IP 字段、密钥或 Agent 版本。白名单不替代站点鉴权和 Turnstile。白名单模式只信任 Cloudflare 入口的 `CF-Connecting-IP`，不使用 `X-Forwarded-For` 等代理头。保留真实 IPv6（Cloudflare Pseudo IPv4 不应使用 Overwrite Headers）。从其他 Worker/反代中转的请求不能等同终端 IP；如果依赖边缘附加限制，可针对该路径在 WAF 用 [`cf.worker.upstream_zone` 拒绝 Worker 子请求](https://developers.cloudflare.com/waf/custom-rules/use-cases/block-worker-subrequests/)。
