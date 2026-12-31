# launchd（macOS）

文件：`deploy/launchd/com.myrelay.gateway.plist`

## 前置与安装

```bash
# 官方安装 bun
curl -fsSL https://bun.sh/install | bash
git clone git@github.com:chentianxiong123/myrelay.git /opt/myrelay
cd /opt/myrelay && bun install
```

## 配置 `config.json`

```bash
cp config.example.json config.json
```

常用字段：

| 字段 | 默认 | 说明 |
|---|---|---|
| `bind` | `127.0.0.1` | 监听地址；对外暴露改 `0.0.0.0` |
| `port` | `8787` | 监听端口 |
| `token` | 示例值 | `/v1/chat/completions` 的 Bearer token，务必改掉 |
| `panelLogin` / `panelPassword` | 空 | 面板 `/panel` 登录保护 |
| `logLevel` | `warn` | 日志级别 |
| `quotaRules` | 空 | 轻量额度扫描规则（见 docs/opencode-zen-免费层调研与实现.md） |

`config.json` 含密钥，只放本机，**绝不进 git**；建议权限 `chmod 600 config.json`。

## 安装依赖与构建

```bash
bun install
cd web && bun install && bun run build   # 产物 web/dist
cd ..
```

## 进程名：显示 `myrelay` 而不是 `bun`

```bash
./scripts/install-runner.sh
# 创建 /usr/local/bin/myrelay -> bun 真实路径
```

之后用 `/usr/local/bin/myrelay run src/index.ts` 启动，`ps` / `/proc/comm` 都显示 `myrelay`。

## 安装 LaunchAgent

```bash
mkdir -p /opt/myrelay/logs
cp deploy/launchd/com.myrelay.gateway.plist ~/Library/LaunchAgents/com.myrelay.gateway.plist
launchctl load -w ~/Library/LaunchAgents/com.myrelay.gateway.plist
launchctl list | grep myrelay
```

plist 默认：
- `Label` = `com.myrelay.gateway`
- `ProgramArguments` = `/usr/local/bin/myrelay run src/index.ts`
- `WorkingDirectory` = `/opt/myrelay`
- `RunAtLoad` + `KeepAlive` = true
- 日志 `bridge.log` / `bridge.err.log`

如果仓库在别的目录或需要用户级安装，修改 plist 中路径；也可以放到 `/Library/LaunchDaemons/` 做全局服务（需 root + `launchctl load -w /Library/LaunchDaemons/...`）。

## 日常操作

```bash
launchctl list | grep myrelay
launchctl stop com.myrelay.gateway
launchctl start com.myrelay.gateway
launchctl unload ~/Library/LaunchAgents/com.myrelay.gateway.plist
launchctl load -w ~/Library/LaunchAgents/com.myrelay.gateway.plist
tail -f /opt/myrelay/bridge.log
```

## 卸载

```bash
launchctl unload ~/Library/LaunchAgents/com.myrelay.gateway.plist
rm ~/Library/LaunchAgents/com.myrelay.gateway.plist
```

## 验证

```bash
curl -sf http://127.0.0.1:8787/health
./scripts/healthcheck.sh
```

面板：`http://<主机>:8787/panel`

## 升级

```bash
./scripts/deploy.sh
# 等价：git pull --ff-only origin main && bun install && (cd web && bun run build) && restart
```

## 备份

```bash
./scripts/backup.sh   # config.json + logs -> backup/，保留最近 10 份
```

## CLI 运维

`bun run myrelay <cmd>`（= `bun run src/cli/index.ts <cmd>`）：

```bash
bun run myrelay status
bun run myrelay health
bun run myrelay logs system 20
bun run myrelay config get port
bun run myrelay config set port 8787
bun run myrelay backup
bun run myrelay restart
```

## 排障

- 启动失败 → `./scripts/logs.sh errors 100` / `tail -50 bridge.err.log`
- 面板打不开 → 检查 `web/dist` 是否构建、`bind`、`panelLogin`
- 上游 429 → 看 `docs/opencode-zen-免费层调研与实现.md`（免费层按出口 IP 限流，不是 key 泄露）
- 端口占用 → 改 `config.json` 的 `port` 后重启

## 安全提醒

- `token`、`panelPassword`、供应商密钥只在 `config.json`（已 gitignore）
- 收紧权限：`chmod 600 config.json`
- 不要把面板/API 直接暴露公网；需要时前置反代 + 鉴权/VPN

