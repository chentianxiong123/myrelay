# Docker

镜像与编排文件在仓库根目录：
- `Dockerfile`（多阶段：builder 构建前端 → runtime 只带运行必需文件）
- `docker-compose.yml`
- `.dockerignore`

```bash
# 准备配置（容器内访问宿主机端口映射时 bind 需为 0.0.0.0）
cp config.example.json config.json
# 编辑 config.json：bind = "0.0.0.0"，配置 token / 实例

docker compose up -d --build
curl http://127.0.0.1:8787/health
```

- 健康检查：镜像内建 `/health` probe
- 卷：`./config.json:/app/config.json:ro`、`./logs:/app/logs`
- 镜像构建/推送：CI 仅在版本 tag（`v*`）触发，发布到 `ghcr.io/<repo>:<tag>` 与 `:latest`
