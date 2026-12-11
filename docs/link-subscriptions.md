# 链路卡片：订阅用量
在「插件 → 链路卡片 → 设置 → 订阅用量」添加、修改或移除订阅。只读取服务商返回的用量响应头，不导入订阅节点、不改变 Agent 或流量池。默认手动刷新；可逐条开启每 1–720 小时自动刷新。手动和自动沿用同一个代理开关。

## 一次性配置
- `FABLE_LINK_SUBSCRIPTION_KEY`：用 `openssl rand -base64 32` 生成独立随机密钥，存为 Worker Secret。妥善保管；换掉密钥需要重新录入订阅链接。
- `FABLE_LINK_SUBSCRIPTION_HOSTS`：逗号分隔的可信订阅域名，精确匹配，不支持通配符。只允许自己信任的 HTTPS 服务商地址。
- 旧版 `FABLE_LINK_SUBSCRIPTIONS` Worker 来源继续可用，不用搬。新增链接在插件里填写即可，不必逐条增加 Worker Secret。

管理员写入的 URL 本身不会回显。D1 只保存密文；普通面板设置导出不包含订阅，完整数据库备份可能包含密文。密钥与备份应分开保存。

## 可选：通过代理刷新
标准 Worker HTTP 子请求不能直接附加通用 HTTP/SOCKS 客户端。要使用代理，配置自己控制的专用 HTTPS 中继：
- `FABLE_LINK_SUBSCRIPTION_RELAY_URL`：固定 HTTPS 端点，不允许地址包含查询参数。
- `FABLE_LINK_SUBSCRIPTION_RELAY_TOKEN`：中继共享令牌（32–256 位字母、数字、下划线或短横线），设为 Worker Secret。

协议：Worker 对该固定端点发送带 Bearer 令牌的 POST，JSON 为 `{"url":"https://可信订阅域名/…"}`；中继认证后经指定代理查询并返回 2xx 与 `subscription-userinfo` 响应头。不要将普通正向代理地址填到中继地址里。中继应另外校验精确域名及实际连接地址、拒绝私网和跳转、限制请求耗时，不转发订阅正文、不记录链接。仅将订阅交给自己控制的中继。启用代理的订阅在代理失败时不切直连，保留最近成功用量。
