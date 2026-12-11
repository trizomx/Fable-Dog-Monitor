# 管理员订阅用量
部署所有者在 Worker 配置 Secret `FABLE_LINK_SUBSCRIPTIONS`（JSON；别名 → 完整 HTTPS 地址，最多 16 项）与配置变量 `FABLE_LINK_SUBSCRIPTION_HOSTS`（逗号分隔精确域名；无通配符）。例如 Secret 的占位值为 `{"example":"https://quota.example.com/path?token=EXAMPLE"}`。不要把真实令牌放进源代码、普通变量、或截图。后台仅按别名添加、由管理员手动刷新，默认不向访客输出。

查询经 Workers 公开 HTTPS 网络，用公有 DNS 预检 A/AAAA，禁止重定向、自定义端口、任意输入地址和私网 IP。DNS 预检不是地址锁定，只能配置经审核、非用户控制的可信域名。只读 `subscription-userinfo` 响应头并取消正文，不读取代理节点或转发流量。D1 仅保留非秘密的用量、别名、名称和更新时间；失败保留上次结果。订阅原始 URL 与令牌不会进入页面、数据库或导出。
