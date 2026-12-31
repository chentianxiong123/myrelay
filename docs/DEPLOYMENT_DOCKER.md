# Docker 部署

> myrelay 只依赖 Bun（自带 fetch / TLS），用官方 `oven/bun:1` 镜像即可跑；
> `config.json`（含密钥）通过卷挂载进容器，**绝不进镜像 / 仓库**。

## 仓库文件

仓库根已提供（可直接构建）：

- `Dockerfile` —— 基于 `oven/bun:1`，安装依赖 + 构建 `web/dist` + 运行
- `docker-compose.yml` —— 端口映射 + `config.json` / `logs` 卷挂载 + 自动重启
- `.dockerignore` —— 排除 `.git` / `node_modules` / `config.json` / `logs` / `backup` / `web/dist`

## Dockerfile

当前是多阶段构建（builder 构建 `web/dist` → runtime 只复制运行必需文件，并带 `/health` HEALTHCHECK）：

```dockerfile
FROM oven/bun:1 AS builder
# ... bun install + web build ...
FROM oven/bun:1 AS runtime
# ... 只复制 src / scripts / web/dist / config.example.json + 生产依赖
EXPOSE 8787
CMD ["bun", "run", "src/index.ts"]
```

完整内容以仓库根 `Dockerfile` 为准；平台说明另见 [deploy/docker/README.md](../deploy/docker/README.md)。

## docker-compose.yml

```yaml
services:
  myrelay:
    build: .
    ports:
      - "8787:8787"
    volumes:
      - ./config.json:/app/config.json:ro   # 本机 config.json（含密钥），只读挂载
      - ./logs:/app/logs                    # 日志落盘
    restart: unless-stopped
```

## .dockerignore

```
.git
node_modules
web/node_modules
web/dist
config.json
logs
backup
*.log
.gitignore
```

## 使用

```bash
# 1. 本机生成 config.json（编辑 token / 密钥 / 出口）
cp config.example.json config.json

# 2. 构建并启动
docker compose up -d --build

# 3. 验证
curl -sf http://127.0.0.1:8787/health
```

## 注意

- `config.json` 走卷挂载，**不进镜像**（含 `token` / `panelLogin` / 供应商密钥）
- 日志落 `./logs`，容器重建不丢
- 容器内出口固定；代理池 / 出口在 `config.json` 配置，与裸机一致
- 面板 `http://<主机>:8787/panel` 构建产物已含在镜像里
