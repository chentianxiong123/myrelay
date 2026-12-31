# 部署讲解（手动 + supervisor）

本文讲如何把 myrelay 跑起来：安装、配置、构建前端、守护进程、升级、备份、排障。
**所有配置字段以 `config.example.json` 为准**，本文只列常用项。

## 1. 前置

- **Bun ≥ 1.x** —— myrelay 唯一运行时，自带 fetch / TLS，零运行时依赖
- **git** —— 拉取代码
- （可选）**supervisor** —— 守护进程自动拉起

## 2. 安装

```bash
git clone git@github.com:chentianxiong123/myrelay.git
cd myrelay
bun install                          # 只装 dev 依赖（TS 类型），秒级
cp config.example.json config.json   # config.json 之后被 gitignore，绝不进仓库
```

## 3. 配置 `config.json`

| 字段 | 默认 | 说明 |
|---|---|---|
| `bind` | `127.0.0.1` | 监听地址。仅本机访问用 `127.0.0.1`；对外暴露改 `0.0.0.0` |
| `port` | `8787` | 监听端口 |
| `token` | `change-me-if-exposed` | 客户端调 `/v1/chat/completions` 的 Bearer token，**务必改掉** |
| `panelLogin` / `panelPassword` | 空 | 设置后 `/panel` 需登录 |
| `autoCheckUpgrade` | `false` | 只检测 GitHub 新 commit，**绝不自动升级** |
| `logLevel` | `warn` | 日志级别 |

`proxyPools` / `templates` / `instances` 用面板管理更安全：打开 `/panel` →「重置配置」→
填各供应商密钥、启用实例、建代理池。比手改 `config.json` 稳（有并发写锁与生效校验）。

## 4. 构建前端

面板是 Vite 构建产物，部署前先构建：

```bash
cd web && bun install && bun run build   # 产物 web/dist，已 gitignore
```

## 5. 启动

直接前台跑（调试用）：

```bash
bun run src/index.ts
```

生产用 supervisor 守护（开机自启 + 崩溃自动拉起）：

`/etc/supervisor/conf.d/myrelay.ini`：

```ini
[program:myrelay]
directory=/opt/myrelay
command=bun run src/index.ts        ; 按实际 bun 路径调整，如 /usr/local/bin/bun
autostart=true
autorestart=true
stdout_logfile=/opt/myrelay/logs/system.log
stderr_logfile=/opt/myrelay/logs/errors.log
```

```bash
supervisorctl reread
supervisorctl update
supervisorctl start myrelay
```

或直接用仓库脚本（识别到 supervisor 服务时走 supervisor，否则后台 bun）：

```bash
./scripts/start.sh
```

## 5·5 CLI 运维

`bun run myrelay <cmd>`（等价 `bun run src/cli/index.ts <cmd>`）提供一套运维命令：

| 命令 | 作用 |
|---|---|
| `status` | 服务状态 + 健康 + 版本 |
| `health` | 健康检查 |
| `logs <type> [n]` | 查看日志（system / requests / errors / runtime） |
| `config get <key>` | 读配置（点路径） |
| `config set <key> <val>` | 写配置（重启生效） |
| `backup` | 备份 config.json + logs 到 `backup/` |
| `restart` | 重启服务 |

## 6. 验证

```bash
curl -sf http://127.0.0.1:8787/health      # 应返回 OK
./scripts/healthcheck.sh                   # 或
./scripts/logs.sh system 20                # 看启动日志
```

面板 `http://<主机>:8787/panel` 应能打开。

## 7. 升级

```bash
./scripts/deploy.sh   # = git pull + bun install + build + restart
```

手动等价：

```bash
git pull --ff-only origin main
bun install
(cd web && bun run build)
supervisorctl restart myrelay
```

> `deploy.sh` 依赖远程可拉取与 supervisor 已注册；本机自用改代码时直接 `bun run src/index.ts`。

## 8. 备份

```bash
./scripts/backup.sh   # config.json + logs 打包到 backup/，保留最近 10 份
```

## 9. 排障

- **启动失败** → `./scripts/logs.sh errors 100`
- **面板不亮** → 检查 `web/dist` 是否构建、`bind` 是否暴露、`panelLogin` 是否拦
- **上游 429** → 冷却规则与 TLS 指纹，见 `docs/` 与 `poc/`（429 常是网关指纹拒绝而非额度耗尽）

## 10. 安全提醒

- `token`、`panelLogin`/`panelPassword`、各供应商密钥只存本机 `config.json`，**绝不进 git**
- 免费额度有风控，密钥与出口请勿外泄
