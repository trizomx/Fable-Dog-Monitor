# Fable-Dog-Monitor 安装到 Cloudflare

Fable-Dog-Monitor 把后台、API 和实时推送部署到一个 Cloudflare Worker。历史数据保存在 D1，哪吒主题由同一个 Worker 提供。安装 Agent 时才需要操作被监控的 VPS。

## 已有 fork 时，从 GitHub Actions 部署

以下步骤适用于 [Fable-Dog-Monitor](https://github.com/trizomx/Fable-Dog-Monitor)。开始前确认 GitHub 上的 `main` 已包含 [主题构建工作流](.github/workflows/build-nezha-theme.yml)和新版 Worker 代码。

### 1. 准备 Cloudflare 资源

1. 打开 Cloudflare 控制台，在 **D1 SQL 数据库**中创建 `fable-dog-monitor-db`，复制数据库 ID。
2. 复制该账户的 **Account ID**。
3. 在账户的 **API 令牌**页面创建令牌。可以用 **Edit Cloudflare Workers** 模板，范围选部署所用的账户，并确认它有 Workers Scripts 编辑和 D1 访问权限。复制令牌值。
4. 为这套新部署生成一个随机 `API_SECRET`。例如在 Mac 终端运行 `openssl rand -hex 32`。它会同时作为 Agent 上报密钥和初始后台密码。

[创建 D1 数据库](https://developers.cloudflare.com/d1/get-started/#2-create-a-database) · [Cloudflare 的 GitHub Actions 配置](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)

### 2. 配置 GitHub Secrets

在 fork 打开 **Settings → Secrets and variables → Actions → New repository secret**，填写这四项。

| GitHub Secret | 值 |
|---|---|
| `CF_ACCOUNT_ID` | Cloudflare Account ID |
| `CF_API_TOKEN` | Cloudflare API 令牌 |
| `D1_DATABASE_ID` | D1 数据库 ID |
| `API_SECRET` | 新生成的随机密钥 |

主题和 API 同域时，`API_BASE` 与 `CORS_ALLOWED_ORIGINS` 留空。需要自定义初始用户名时可另设 `API_USER_NAME`，默认是 `admin`。

### 3. 部署 Worker 和启用哪吒主题

1. 打开仓库的 **Actions**。如果 fork 暂停了工作流，先启用。
2. 运行 **Deploy to Cloudflare Workers → Run workflow → main**，部署成功后进入 Cloudflare 的 **Workers 和 Pages**，打开 `fable-dog-monitor`，复制它的 `workers.dev` 地址。工作流会配置 D1 的 `DB` 绑定和 DO 的 `METRICS_BROADCASTER` 绑定，应用首次访问时创建表。
3. 在 Actions 中运行 **Build Nezha theme → Run workflow → main**。完成后，仓库会出现 `dist` 分支。主题由 Worker 从这个分支加载，GitHub Pages 可以留待以后需要单独托管时再启用。
4. 打开 Worker 地址加上 `/admin#/admin`。用用户名 `admin`（或配置的用户名）和 `API_SECRET` 登录。
5. 到 **主题**页，填入下面的地址，预览后应用。首页和后台使用同一个 Worker 域名。

```text
https://github.com/trizomx/Fable-Dog-Monitor/tree/dist
```

6. 在后台新增一个节点，从该节点复制安装命令到 VPS 执行。先在首页确认节点在线，再打开详情看历史。30 天视图随着采集逐步累积。

### 4. 以后更新

GitHub 工作流启用且 Secrets 配置完成后，推送到 `main` 会自动构建并部署 Worker，主题源码变化时也会更新 `dist`。也可以随时在 Actions 手动运行。

## 给其他人安装时，使用 Deploy to Cloudflare 按钮

[Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Ftrizomx%2FFable-Dog-Monitor) 读取 GitHub 上的公开版本，为使用者创建自己的代码仓库，并按 Wrangler 配置建立 Worker 和所需的 Cloudflare 资源。发布新版 `main` 后再用此入口。

向导中可选用构建命令 `npm run build:frontend`、部署命令 `npx wrangler deploy`。把新生成的 `API_SECRET` 填为 Worker 密钥。若向导未提供该字段，可在 Worker 的 **设置 → 变量和密钥**中补上后再登录。Worker 就绪后，在后台应用发布者仓库的哪吒主题地址，再新增节点并安装 Agent。

[Cloudflare 一键部署按钮的行为](https://developers.cloudflare.com/workers/platform/deploy-buttons/)
