# 上游渠道：`agnes`

> 实现类型：`openai` · 配置文件：`config.json` → `templates.agnes` / `instances[*].template="agnes"`

## 概览

- 实现源码：`src/providers/openai.ts`
- 上游地址：`https://apihub.agnes-ai.com/v1`
- 额度层级：`free`
- 本地实例数：3（启用 3）

## 模型

```
agnes-3.0-flash
```

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | API 密钥 | 是 | 是 |  |

## 上游特性

### 上游特性（通用 OpenAI 兼容渠道）

- 协议：标准 OpenAI Chat Completions 兼容。`POST {upstream}/chat/completions`，`Authorization: Bearer <apiKey>`（apiKey 可空）。
- 请求体透传（只覆盖 model），上游响应流（JSON / SSE）原样透传；采集 `content-type` / `retry-after`（及常见 ratelimit reset 头）。
- 无特殊协议转换/无自定义 TLS 指纹（直连走 Bun fetch，HTTP/SOCKS5 代理和 ipFamily 由 `src/net.ts` 统一处理；ECH 出口可用 `ech`）。
- 失败归因交给 Router/Gateway：出口连通失败 → `exitHealth`；HTTP 错误（含 429）→ 按冷却规则/retry-after 冷却 `(实例,出口)` 或实例；支持池内换出口重试。
- 各家差异主要体现在 `upstream`、`models`、`fields`（API key/PAT/Cookie/OAuth token）、`keyUrl`、`tier`、可选 `actions`（如成长/签到）；详情见本页配置表。


## ECH 直连说明（本渠道当前用法）

- 当前本地 3 个 agnes 实例（`agnes-1/2/3`）的 `exit` 均设为 **`ech`**（面板「出口」选 **ECH 直连**）。
- ECH = Encrypted Client Hello：通过本机 `echproxy`（DoH 获取目标域 ECHConfig + 加密 ClientHello）**直连目标**，隐藏 SNI/指纹，规避 DPI 风控。
- 依赖与配置：
  - 启动本机 `echproxy`（`github.com/chentianxiong123/echproxy`，默认 `http://127.0.0.1:10090`，配置项 `config.ech.proxyUrl`）；
  - `config.ech.proxyUrl` 默认 `http://127.0.0.1:10090`；DoH 端点由 echproxy 自身启动参数控制，需能提供目标域 ECHConfig；
  - 优先级：环境变量 `ECH_PROXY_URL` > `config.ech` > 内置默认。
- 注意：
  - ECH 出口**不走代理**，对上游暴露的是本机真实出口 IP（隐藏的是 SNI，不是 IP）；
  - ECH 失败返回 502，**不回退直连**（避免意外泄 IP，与代理失败策略一致）；
  - 相关细节见 `docs/ECH.md`；面板实例编辑弹窗也会显示该说明（模板 `help` 字段）。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
