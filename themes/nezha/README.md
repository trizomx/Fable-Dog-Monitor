# Fable-Dog-Monitor 哪吒主题

公开页沿用哪吒组件。主题的接口和订阅方式遵循仓库根目录的主题开发文档，管理入口使用上游的 `/admin#/admin`。

```bash
pnpm --dir themes/nezha install --frozen-lockfile
pnpm --dir themes/nezha run build
```

主题产物为 `dist/index.html` 和 `dist/assets/`。GitHub Actions 构建后会把产物追加到 `dist` 分支。部署 Worker 并添加一台 Agent 后，在后台的「主题」页选择自定义主题，从该仓库的 `tree/dist` 或相应提交加载。相同域名下，主题通过 Worker 自己的接口读取数据。

本地开发可以用 `MONITOR_URL=http://127.0.0.1:8787 pnpm --dir themes/nezha run dev` 把公开 API 和 WebSocket 转到正在运行的 Worker。

历史档位是实时、1 天、7 天和 30 天。上游 Worker 负责检验登录，并写入 D1 后按 30 天滚动清理。30 天视图与新 Worker 一同部署。哪吒主题的原始许可见同目录的 [LICENSE](LICENSE)。
