# 管理员发布

GitHub 的 `codex/production` 分支是生产发布来源。通过测试的提交由 Actions 构建为 Linux Web 镜像，连同校验清单上传到同仓库 GitHub Release。镜像只包含公开仓库的应用和依赖，运行配置及凭据由生产 Compose 在启动时注入。

## 首次接入

1. 从服务器拉取并核对已经构建的 `codex/production` 提交。保持现有生产环境文件和数据卷。
2. 准备能通过浏览器证书校验的管理员 HTTPS 入口。使用公网 IP 时，可参考 `admin-ip.Caddyfile` 通过端口 443 验证和自动续期证书。该 Caddy 代理应和现有 Compose Web 服务处在同一网络中。
3. 在服务器的 `deploy/production/.env.production` 中填入 `FACTORY_ADMIN_ORIGIN`（HTTPS 源）和 `FACTORY_RELEASE_ADMINS`（逗号分隔的平台运维账号）。启用 HTTPS 管理入口后，平台运维账号需重新登录。
4. 在服务器的项目目录运行以下首次切换命令。它先下载并校验镜像，备份数据库，执行该提交的迁移，然后仅切换 Web。确认 Web 健康后启动发布服务。

```sh
sudo env FACTORY_RELEASE_ROOT="$PWD" \
  FACTORY_RELEASE_STATE=/var/lib/factory-release \
  FACTORY_RELEASE_REPO=lingchaojie/factorySystem \
  python3 deploy/releases/worker.py bootstrap "$(git rev-parse HEAD)"
sudo bash deploy/releases/install-worker.sh
```

## 日常发布

把代码推送到生产发布分支。构建成功后，进入 HTTPS 平台后台的「系统更新」，选择版本并点击「发布此版本」。任务同一时间只执行一件，页面断线后会重新连接。镜像下载和校验期间旧版继续运行。就绪检查验证新版本及数据库连接，检查失败会自动启动切换前的镜像。

普通发布只支持数据库结构一致的版本，不执行 seed 或迁移。需要数据库迁移的版本应先单独评估并通过上述显式迁移流程处理。发布服务日志可通过 `journalctl -u factory-release` 查询，部署状态保存在 PostgreSQL，当前镜像配置和首次备份保存在 `/var/lib/factory-release`。
