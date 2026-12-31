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
| `mihomo status` | mihomo 控制面：订阅 / worker listener / 内存 |
| `mihomo nodes [订阅]` | mihomo 节点列表（只读，存活节点） |
| `mihomo worker [sync]` | worker 状态 / 重新生成（订阅刷新后跑） |
| `quota <pool> <instance>` | 测额度：用实例身份对池内每个节点发真实请求（**会消耗上游额度**） |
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
| `GET /api/mihomo/status` | mihomo 订阅 / 节点连通性（控制面） |
| `GET /api/mihomo/nodes?provider=&alive=&q=&maxDelay=` | 节点列表 + 连通性 |
| `POST /api/mihomo/healthcheck` | 触发订阅全量健康检查 |
| `POST /api/mihomo/reload` | 热重载 mihomo 配置 |
| `GET /api/mihomo/worker` | worker 状态（端口 / 用户数 / 订阅） |
| `POST /api/mihomo/worker/sync` | 重新生成 worker 配置（写 config + worker-map + reload） |
| `POST /api/proxy-pool/test-instance` | 测额度（实例 × 池内出口） |

## 出口 / 池 / 额度（核心模型）

| 层 | 归谁 | 是什么 |
|---|---|---|
| **出口** | mihomo | `listeners`（端口级）：一个 listener 端口 = 一个固定节点 = 稳定 IP |
| **池** | mihomo 订阅 / 组 | `proxy-provider`（订阅）或 `proxy-group`（组）—— 一堆节点 |
| **额度** | myrelay | `pairHealth`（实例 × 出口），内部管理，不侵入 mihomo |

- 出口页只列 `listeners` 的 20 个真实端口出口；worker 节点归到池页。
- 池页的订阅级池是 **worker 池**（见下），手动池（`全部出口`）才是「出口的集合」。

### mihomo IN-USER worker（按节点发请求）

mihomo 的出口只能「按端口」指定（1 个 listener = 1 个节点），节点多了端口爆炸。
解法：**1 个 worker listener + N 个用户名 + `IN-USER` 规则**：

```yaml
listeners:
  - name: worker
    type: http
    port: 10030
    listen: 127.0.0.1
    rule: worker
    users: [{ username: u1, password: pass }, ...]

sub-rules:
  worker:
    - IN-USER,u1,w1
    - IN-USER,u2,w2
    ...
```

连接 `http://u1:pass@127.0.0.1:10030` = 走第 1 个节点。
myrelay 读 `worker-map.json`（`user → provider/name`）把它们变成「虚拟出口」，
现有 `forceExit` / `pairHealth` / `test-instance` 直接复用。

- 生成：`POST /api/mihomo/worker/sync`（`src/worker-gen.ts`）或 CLI `mihomo worker sync`
- **订阅刷新后要重跑**（节点名会变）
- `worker-map.json` **不入库**（含节点名 + 密码）
- 测额度：`POST /api/proxy-pool/test-instance {pool:"<订阅名>", instanceId:"<实例>"}`

### 坑

- `IN-USER` 规则要 **`mode: rule`**（`mode: global` 不走 `match()`，规则不生效）
- `listeners[].users` 是**每个 listener 自己的**用户名表（不是全局 `authentication`）
- 规则目标必须是**顶层 proxy 或 proxy-group**（订阅里的节点名不在顶层表里）
- 节点名跨订阅会重复（NoMoreWalls 与 ermaozi 有 189 个同名）→ 出口名用 `provider/name`
- 测额度 = **真实请求**，会消耗上游额度；2767 节点全量测约 30 分钟（并发 3）

## 注意事项

- **不触发上游网络**：不跑 chat/completions / probe / test-all / 批量探测。
- 改 config 后**重启才生效**（`bun run myrelay restart`）。
- 面板 `/panel`；登录用 `panelLogin` / `panelPassword`。
- 日志：`logs/system.log`（系统）、`logs/requests.log`（请求）。
- ECH 出口：实例出口 `ech` 经本机 echproxy 的绝对 URI 正向代理（见 `docs/ECH.md`）；参数 `config.ech.proxyUrl` / `timeoutMs`。
