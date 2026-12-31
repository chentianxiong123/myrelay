# Docker

镜像与编排文件在仓库根目录：
- `Dockerfile`（多阶段：builder 构建前端 → runtime 只保留运行必需文件 + HEALTHCHECK）
- `docker-compose.yml`
- `.dockerignore`

## 构建与运行

1. 准备配置（`config.json` 通过卷挂载，不进镜像）：

```bash
cp config.example.json config.json
# 编辑 config.json：
#   bind 改为 "0.0.0.0"（否则宿主机无法通过端口映射访问）
#   设置 token / panelLogin / panelPassword / 各实例与代理池
```

2. 启动：

```bash
docker compose up -d --build
```

3. 验证：

```bash
curl -sf http://127.0.0.1:8787/health
docker compose logs -f myrelay
```

面板：`http://<主机>:8787/panel`

## 文件说明

`Dockerfile` 结构：

```dockerfile
FROM oven/bun:1 AS builder
# bun install + 前端构建 web/dist
FROM oven/bun:1 AS runtime
# 只复制 src / scripts / web/dist / config.example.json + 生产依赖
EXPOSE 8787
HEALTHCHECK ...   # 调内置 /health
CMD ["bun", "run", "src/index.ts"]
```

`docker-compose.yml`：

```yaml
services:
  myrelay:
    build: .
    ports:
      - "8787:8787"
    volumes:
      - ./config.json:/app/config.json:ro
      - ./logs:/app/logs
    restart: unless-stopped
```

`.dockerignore` 排除 `.git` / `node_modules` / `web/node_modules` / `web/dist` / `config.json` / `logs` / `backup` / `*.log`。

## 运行与运维

```bash
docker compose logs -f myrelay
docker compose restart myrelay
docker compose down            # 停止；数据卷（config/logs 挂载）保留
docker compose up -d --build   # 重建升级
```

- 健康检查：镜像自带 `/health` probe
- 日志：挂载到宿主机 `./logs`
- 配置：`config.json` 只读挂载；修改后重启容器生效
- 代理池/出口与裸机一致，在 `config.json` 里配置；容器内固定出口由你的部署环境决定
- 升级：`git pull && docker compose up -d --build`
- 备份：备份宿主机 `config.json` 与 `logs/`

## 注意

- `bind` 必须是 `0.0.0.0`（容器内监听 `127.0.0.1` 时端口映射无效）
- `config.json` 含密钥，勿提交 git；注意宿主机文件权限 `chmod 600 config.json`
- 镜像构建/推送由 GitHub Actions 在版本 tag（`v*`）时触发，推到 `ghcr.io/<repo>:<tag>` 与 `:latest`；普通 push 不触发
