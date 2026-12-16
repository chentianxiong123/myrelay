# Docker 部署（参考）

> **标注：本方案未在容器环境实测，仅供参考。**
> 原理可靠 —— myrelay 只依赖 Bun（自带 fetch / TLS），用官方 `oven/bun:1` 镜像即可跑；
> `config.json`（含密钥）通过卷挂载进容器，**绝不进镜像 / 仓库**。

## 仓库文件

仓库根已提供（可直接构建）：

- `Dockerfile` —— 基于 `oven/bun:1`，安装依赖 + 构建 `web/dist` + 运行
- `docker-compose.yml` —— 端口映射 + `config.json` / `logs` 卷挂载 + 自动重启
- `.dockerignore` —— 排除 `.git` / `node_modules` / `config.json` / `logs` / `backup` / `web/dist`

## Dockerfile

```dockerfile
FROM oven/bun:1
WORKDIR /app

# 先拷依赖清单，命中层缓存
COPY package.json bun.lock ./
RUN bun install

# 再拷源码，构建前端
COPY . .
RUN cd web && bun install && bun run build

EXPOSE 8787
CMD ["bun", "run", "src/index.ts"]
```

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
