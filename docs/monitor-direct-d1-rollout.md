# 监控历史直接写入 D1：灰度发布与回退

默认关闭。未设置 Worker 的 MONITOR_DIRECT_D1_NODES 时，不会给任何新节点分配 D1 周期。先发布后台并保留既有 MonitorBuffer / MonitorSnapshot 绑定；再发布 Agent、核对对应发行包，之后通过逗号分隔的服务器 UUID 白名单开启少量节点。白名单最多 17 台，不建议首日全开。只有具备协议能力的 Linux amd64/arm64 Agent、开启本地离线历史、上报间隔不超过 60 秒、计划通过请求和存储大小上限，才会分配到 D1。旧 Agent、无任务节点、NextTrace 以及超出密度的配置仍走旧链路。

直接写入只替换探测历史的持久化。CPU、流量等普通指标不变，实时探测结果仍用共享 MonitorSnapshot。探测按已配置的 30/60 秒检查；一块 5 分钟历史在结束并延期 2 分钟后可提交。在此之前，30 秒细线数据有近期真实 Snapshot 探测点，后续从原读接口与持久化历史合并。没有新增前台定时查 D1。Agent 仅凭当前队列的 SHA-256、epoch 与全量接受计数确认本地出队，普通 HTTP/WSS 指标确认或预览成功不清队列。

建议先验证旧 Agent、普通上报、近期与长区间曲线、私有节点、凌晨预重置额度；只选 1 台 4 项以内的 Ping/TCP 节点，确认切换前后和回退后旧历史仍可读取；再观察至少一个完整 Cloudflare 日并核对 MonitorBuffer 的 GB-s、Snapshot 和 D1 读写。移出名单会在新 Agent 下次取计划时安排未来完整块回退，不是立即切换。在途 D1 归属和未确认数据不变。不要删绑定/表，回退到不认识归属记录的旧 Worker，或在 D1 活跃时直接降级节点 Agent；先确认回退边界已过且历史已提交。

17 台满负载时，上限 4,896 个新五分钟块/日，另有年龄索引、压缩标记、清理、30 天摘要和少量重试。真实 Cloudflare 延迟及额度不能从本地 Workerd 测试外推成保证。

本地检查：在 agent 目录 go test ./internal/cfprobe；根目录跑 test/monitor-direct-store.test.js、test/monitor-packed-preview.test.js、test/monitor-inline-http-budget.test.js；构建本地 Worker bundle 后运行 scripts/test-monitor-direct-local.mjs，并验证 scripts/test-monitor-agent-local.mjs 的旧协议及 inline 两种模式。
