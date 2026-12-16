---
name: myrelay-ops
description: 运维 myrelay 服务。当需要查看 / 重启 / 备份 / 修改配置 myrelay 时使用。
---

# myrelay 运维

## 服务

- 仓库 `/opt/myrelay`；服务 supervisor `myrelay`；监听 `0.0.0.0:8787`
- 配置 `config.json`（含密钥，**绝不 `git add`**）；字段以 `config.example.json` 为准

## CLI

`bun run src/cli/index.ts <cmd>`（或 `bun run myrelay <cmd>`）：

| 命令 | 作用 |
|---|---|
| `status` | 服务状态 + 健康 + 版本 |
| `health` | 健康检查 |
| `start` / `stop` / `restart` | 服务控制（优先 supervisor） |
| `logs <type> [n]` | 日志（system / requests / errors / runtime） |
| `config get <key>` | 读配置（点路径，如 `port`、`instances.0.id`） |
| `config set <key> <val>` | 写配置（JSON 值，服务热重载生效） |
| `config show` | 完整配置（密钥脱敏） |
| `config path` | config.json 路径 |
| `instances list` | 实例列表（id/模板/启用/出口） |
| `instances add <tpl> <id>` / `instances remove <id>` | 加 / 删实例 |
| `pools add <name> <type> <addr>` / `pools remove <name>` | 加 / 删代理池 |
| `templates list` | 模板列表 |
| `config validate` | 校验 config.json |
| `stats` | 概览（走服务 API） |
| `unban <id>` | 解除冷却 / 隔离（走服务 API） |
| `instances enable\|disable <id>` | 启用 / 禁用实例 |
| `pools list` | 代理池列表 |
| `settings` | 全局设置查看 |
| `settings set <k> <v>` | 改全局设置（热重载生效） |
| `backup` | 备份 config.json + logs 到 `backup/` |
| `version` | 版本 + git hash |

## API

| 方法 路径 | 作用 |
|---|---|
| `GET /health` | 探活 |
| `GET /v1/models` | 模型列表 |
| `GET /api/stats/summary` | 概览 |
| `GET /api/system` | 系统状态 |
| `GET /api/logs?type=system&n=100` | 读日志 |
| `POST /api/backup` | 触发备份 |
| `POST /api/server/restart` | 重启服务 |

## 注意事项

- **不触发上游网络**：不跑 chat/completions / probe / test-all / 批量探测。
- 改 config 后**重启才生效**（`bun run myrelay restart`）。
- 面板 `/panel`；登录用 `panelLogin` / `panelPassword`。
- 日志：`logs/system.log`（系统）、`logs/requests.log`（请求）。
- ECH 出口：实例出口 `ech` 走 curl-ech（见 `docs/ECH.md`）；参数 `config.ech`。
