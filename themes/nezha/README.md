# Fable-Dog-Monitor 哪吒主题

公开页沿用哪吒组件。主题的接口和订阅方式遵循仓库根目录的主题开发文档，管理入口使用上游的 `/admin#/admin`。

```bash
pnpm --dir themes/nezha install --frozen-lockfile
pnpm --dir themes/nezha run build
```

主题产物为 `dist/index.html` 和 `dist/assets/`。GitHub Actions 构建后会把产物追加到 `dist` 分支。部署 Worker 并添加一台 Agent 后，在后台的「主题」页选择自定义主题，从该仓库的 `tree/dist` 或相应提交加载。相同域名下，主题通过 Worker 自己的接口读取数据。

本地开发可以用 `MONITOR_URL=http://127.0.0.1:8787 pnpm --dir themes/nezha run dev` 把公开 API 和 WebSocket 转到正在运行的 Worker。

实时和普通历史不依赖插件：访客可看 1 天，已登录用户还可看 7 天。主题从提供该节点、WebSocket 和历史数据的同一 Worker 的 `GET /api/config` 读取 `plugins.advanced_history`。启用后才显示在线记录；指标图和网络图的 30 天入口还要求 Worker 支持 720 小时且当前用户已登录。插件关闭、旧 Worker 没有这个字段或能力未能确认时，不展示高级入口，也不请求高级数据。权限仍由 Worker 最终校验。

后台切换后，刷新主题即可看到变化；已打开的主题回到前台或保持前台约一分钟也会重新核对设置。当前哪吒主题仅展示第一个 `apiBase` 的节点，不会将其他 Worker 的授权或插件设置应用到这些节点。

节点详情的「系统」以纯文字显示探针上报的发行版名称及版本，例如将 `Debian GNU/Linux 12 (bookworm)` 简写为 `Debian 12`，并与架构和 Agent 版本以同一行显示。仅上报 `Linux` 时不会推测发行版，未识别的系统保留原名。首页卡片和列表仍显示系统图标；未识别或加载失败时显示通用图标。发行版标识取自本仓库的 `public/os-icons`，构建后随主题分发，无需第三方图床。

顶部「在线」按原版哪吒口径统计前台实时连接，不计探针上报。同一浏览器的多个连接分别计数。现有 WebSocket 登记本次连接后，在首条 `hello` 返回在线数；其他前台连接进入或离开时发送更新，不额外建立连接或定时唤醒 Worker。首个数字到来前显示加载占位。旧 Worker、没有可订阅节点或连接失败时才回退到低频 `GET /__do/health`；计数不可用显示「—」，实际为零时显示 0。

哪吒主题的原始许可见同目录的 [LICENSE](LICENSE)。
