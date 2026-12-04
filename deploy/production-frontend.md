# 前端生产发布与回退

生产前端目前使用 `tsz-prod-a` 上的 Compose 项目 `tsz-frontend`，共享 Nginx 和 `tsz-prod-edge` 网络。Web 和 Admin 使用各自的生产镜像。`tshb-test` 继续由各仓主线自动发布。

## 准备镜像

1. 在目标仓选定当前 `main` 的成功 push CI。手动运行本仓的 `production-image.yml`，填入该 CI 的 run ID。工作流校验仓库、主线、提交、run 和结果，并从同一份通过校验的生产包封装镜像。
2. 从成功的生产工作流下载名称包含该组件、SHA 和 attempt 的制品。核对 `image.json`、`release.json`、`candidate.json` 的组件、源仓库、源码 SHA、CI run/attempt 以及生产构建参数。计算 `image.tar.gz` 和 `release.tar.gz` 的 SHA-256，与回执比较。
3. 保存每个活动容器的完整镜像 ID 和可恢复的 `docker image save` 归档，记录归档 SHA-256。保存生产 Compose、Nginx 配置、容器 ID 和当前 HTTP 版本。确认实际生产 API 契约与本次候选及回退版本均兼容。若生产没有可追溯的 OpenAPI 或运行时契约，先补齐来源证据。
4. 在隔离项目运行候选和回退用例。上线窗口里将候选镜像载入生产 Docker，核对 `docker image inspect` 的 `.Id` 与 `image.json` 一致。将 `TSZ_WEB_IMAGE` 和 `TSZ_ADMIN_IMAGE` 都初始化为当前活动镜像的完整 `sha256:…` ID。保留回退包和回执。

## 单组件切换

确认上线窗口和共享运维锁。使用原生产项目名及原 Compose 所在目录，确保 Nginx、后端路由和对端配置与准备时一致。

保持对端的镜像 ID，设置本次要切换的服务的镜像 ID。以 `web` 为例，Admin 使用同样的命令并将服务名改为 `admin`。

```bash
docker compose --env-file /absolute/path/to/frontend-images.env \
  -p tsz-frontend -f docker-compose.prod.yml \
  up -d --no-deps --no-build --pull never web
docker compose -p tsz-frontend -f docker-compose.prod.yml \
  --env-file /absolute/path/to/frontend-images.env exec -T nginx nginx -t
docker compose -p tsz-frontend -f docker-compose.prod.yml \
  --env-file /absolute/path/to/frontend-images.env exec -T nginx nginx -s reload
```

选择镜像的环境文件只包含两端的镜像 ID，调用前确认进程环境没有覆盖同名变量。替换容器到 Nginx 重载之间可能短暂返回 502。检查目标容器的镜像 ID、目标域名的 HTTPS 页面、`/version.json` 和匿名 API 响应。对端容器 ID、镜像和页面版本、Nginx 容器 ID 与 API 应保持发布前状态。首次独立发布时 Web 的旧镜像可能没有 `/version.json`，回读其首页静态资源路径集合的指纹。

## 回退

仅把目标服务的镜像 ID 改回已验证的前一版，再执行相同的单服务切换与 Nginx 重载。若本地已无旧镜像，先校验回退归档 SHA-256，载入后核对完整镜像 ID。复查目标容器、HTTPS 页面、版本或静态资源指纹和 API，并复验对端。每次切换验收后记录活动和前一版镜像，保留两份归档。
