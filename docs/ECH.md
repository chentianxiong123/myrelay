# ECH 直连出口

ECH（Encrypted Client Hello）加密 TLS ClientHello，隐藏 SNI / 指纹，规避 DPI 风控。
myrelay 通过外部 `curl-ech`（DoH + ECH）发送请求：**不走代理，直连目标**。

## 启用：出口标记

把实例的出口设为 `ech`（或 `ech直连` / `ech 直连`）：

- 面板「供应商」页 → 实例 → 出口选 `ech`；
- 或 config：`instances[i].proxyPool = "ech"`；
- 或 CLI：`bun run myrelay config set instances.0.proxyPool ech`（热重载生效）。

出口被 `isEchProxy` 识别 → `fetchVia` 走 `echFetch` → `curl-ech`。

## 当前使用 ECH 的渠道

- **agnes** 模板的实例默认配置为 `exit: ech`（ECH 直连）；详见 `docs/providers/agnes/README.md`。

## 配置（`config.ech`）

```json
"ech": {
  "curlPath": "/usr/local/bin/curl-ech",
  "dohUrl": "https://edge.1molchuan.top/linuxdo"
}
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `curlPath` | `/usr/local/bin/curl-ech` | curl-ech 二进制路径 |
| `dohUrl` | `https://edge.1molchuan.top/linuxdo` | DoH 端点（提供目标域 ECHConfig） |

优先级：`config.ech` > 环境变量 `ECH_CURL_PATH` / `ECH_DOH_URL` > 内置默认。

CLI：`bun run myrelay config set ech.curlPath <path>` / `config set ech.dohUrl <url>`。

## 依赖：curl-ech

```bash
# 静态二进制，放 /usr/local/bin/curl-ech 并 chmod +x
curl-ech --version
```

## 注意

- ECH 出口**不走代理**（直连目标）—— 对上游而言暴露的是本机真实出口 IP。
- DoH 端点需能提供目标域的 ECHConfig（并非所有域都支持 ECH）。
- ECH 失败返回 502（provider 捕获），**不回退直连**（与代理失败策略一致，防泄 IP）。
