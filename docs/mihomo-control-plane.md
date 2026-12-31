# mihomo 控制面：myrelay 当 GUI

## 目标

myrelay 当 mihomo 的图形控制面，只通过 mihomo controller API（`127.0.0.1:9090`）**只读**观察：

- **代理页面**：展示 mihomo 订阅与节点，按自己的内存观察决定「接下来走哪个出口」。
- **实例页面**：控制「哪些出口有额度」（复用 `pairHealth` / `test-instance`）。
- **myrelay 不侵入 mihomo**：不写 mihomo 配置、不 reload、不触发 healthcheck；订阅/节点/链式/健康检查由 mihomo 自己决定。

最终目的只有一个：**测出哪些出口还带着 opencodezen 的匿名免费额度**，并让选路只走这些出口。

## 分工边界

| 关注点 | 归谁 | 数据源 |
|---|---|---|
| 节点层连通性（活不活、延迟） | mihomo | controller `/providers/proxies`、`/proxies/{name}/delay` |
| 出口层（端口 ↔ 出口） | myrelay | `exits` |
| 额度层（身份 × 出口） | myrelay | `pairHealth`、`POST /api/proxy-pool/test-instance` |

- mihomo 不负责删 listener；连通性过滤在 myrelay 出口层做。
- myrelay 不新建 listener 端口：2000 个免费节点绝不逐节点开端口（FD / 端口 / 配置体积都爆）。

## 架构

```
myrelay (身份/额度/选路)
   │  controller API 127.0.0.1:9090 + secret
   ▼
mihomo (订阅/节点/连通性)
```

## API 契约（myrelay 面板）

```
GET  /api/mihomo/status               controller 连通性 + 订阅概览
GET  /api/mihomo/providers            订阅列表 + 节点数
GET  /api/mihomo/nodes?provider=&alive=&q=&maxDelay=
GET  /api/mihomo/worker               worker-map 只读状态
POST /api/mihomo/scan                 重新扫描 listeners → 出口（只读发现）
```

## 安全

- controller 绑 `127.0.0.1:9090`（不再 `0.0.0.0`），并设置 `secret`。
- `secret` 存 `config.json` 的 `mihomoSync.secret`，面板只回 `******`。

## 分期

1. **一期（已完成）**：controller 安全（绑 127.0.0.1 + secret）+ mihomo API 客户端（`src/mihomo-control.ts`）+ 代理页面「节点」页签（只读 + 过滤）。
2. 二期：连通性过滤真正参与选路（死节点不进池）。
3. 三期：实例页面额度控制（`test-instance` + `pairHealth` 已有，补 UI）。
4. 四期（可选）：免费池逐节点额度批测（并发归因待定）。

## 不做

- 不给免费节点逐节点开 listener 端口。
- 不在 myrelay 里重造 mihomo 的延迟测速（直接用 controller 的 `/proxies/{name}/delay`）。
- 不写 mihomo 配置、不 reload、不触发 healthcheck（`scripts/worker-gen.ts` 是离线手动工具，不属于运行时）。
- 不持久化运行期冷却/选路状态（重启清零）。
- 不动 10000–10019 这 20 个真实出口端口。
