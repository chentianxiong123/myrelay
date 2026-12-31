# systemd（Linux）

文件：`deploy/systemd/myrelay.service`

## 前置与安装

```bash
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

## 安装 systemd unit

```bash
sudo cp deploy/systemd/myrelay.service /etc/systemd/system/myrelay.service
sudo systemctl daemon-reload
sudo systemctl enable --now myrelay
sudo systemctl status myrelay
```

默认 unit：
- `WorkingDirectory=/opt/myrelay`
- `ExecStart=/usr/local/bin/myrelay run src/index.ts`
- 日志走 journald（`journalctl -u myrelay -f`）

如果部署目录/用户不同，修改 `WorkingDirectory`、`ExecStart`、`User`。

## 日常操作

```bash
sudo systemctl start|stop|restart myrelay
sudo systemctl status myrelay
journalctl -u myrelay -n 100 --no-pager
sudo systemctl daemon-reload   # 改 unit 后
sudo journalctl --vacuum-time=7d
```

## 卸载服务

```bash
sudo systemctl disable --now myrelay
sudo rm /etc/systemd/system/myrelay.service
sudo systemctl daemon-reload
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

