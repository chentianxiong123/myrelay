# ECH 出口（经 echproxy）

ECH（Encrypted Client Hello）加密 TLS ClientHello，隐藏 SNI / 指纹，规避 DPI 风控。
myrelay 的 ECH 出口通过本机常驻的 **echproxy**（`github.com/chentianxiong123/echproxy`）发请求：
`echFetch()` 走 echproxy 的**绝对 URI 正向代理**（DoH + ECH + TLS 指纹由 echproxy 完成），**不需要本地 CA**。

## 启用：出口标记

把实例的出口设为 `ech`（或 `ech直连` / `ech 直连`）：

- 面板「供应商」页 → 实例 → 出口选 `ech`；
- 或 config：`instances[i].proxyPool = "ech"`；
- 或 CLI：`bun run myrelay config set instances.0.proxyPool ech`（热重载生效）。

出口被 `isEchProxy` 识别 → `fetchVia` 走 `echFetch` → 本地 echproxy。

## 配置（`config.ech`）

```json
"ech": {
  "proxyUrl": "http://127.0.0.1:10090",
  "timeoutMs": 35000
}
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `proxyUrl` | `http://127.0.0.1:10090` | 本机 echproxy 的 HTTP 正向代理地址 |
| `timeoutMs` | `35000` | 单次请求总超时（毫秒），范围 1000–120000 |

优先级：环境变量 `ECH_PROXY_URL` > `config.ech` > 内置默认。

CLI：`bun run myrelay config set ech.proxyUrl http://127.0.0.1:10090`。

## 依赖：echproxy

echproxy 是独立服务（独立仓库 `github.com/chentianxiong123/echproxy`），需要先启动：

```bash
echproxy -listen 127.0.0.1:10090 -fingerprint stdlib \
  -doh https://edge.1molchuan.top/linuxdo -ca /tmp/echproxy/ca.pem -max-concurrent 32
```

健康检查：`curl http://127.0.0.1:10090/healthz`（返回 `{"ok":true,...}`）。

> 说明：当前 Go 1.26 + uTLS v1.8.2 的 `chrome` 指纹在部分 ECH provider（如 Cloudflare）上会报
> `tls: invalid signature by the server certificate`；遇到时用 `-fingerprint stdlib`（Go 原生 TLS，仍走 ECH）。

## 注意

- ECH 出口的 DoH + ECH 由 echproxy 完成；对上游而言暴露的是本机（或 echproxy 所在机器）的真实出口 IP。
- echproxy 的 DoH 端点需能提供目标域的 ECHConfig（并非所有域都支持 ECH）。
- ECH 失败返回 502（provider 捕获），**不回退直连**（与代理失败策略一致，防泄 IP）。
