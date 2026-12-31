# 上游渠道：`nvidia`

> 实现类型：`openai` · 配置文件：`config.json` → `templates.nvidia` / `instances[*].template="nvidia"`

## 概览

- 实现源码：`src/providers/openai.ts`
- 上游地址：`https://integrate.api.nvidia.com/v1`
- 额度层级：`free`
- 本地实例数：1（启用 1）
- 申请密钥：https://build.nvidia.com

## 模型

```
minimaxai/minimax-m3.1-flash
moonshotai/kimi-k3.1-pro
stepfun-ai/step-5-preview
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

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。

## 实测记录（2026-12-31）

- `/v1/models`：200，公开目录（无需鉴权），33 个模型；不能作为推理权限证明。
- **可用模型**：`qwen/qwen4-35b-a3b` 经网关 `/v1/chat/completions` **HTTP 200 SSE** 成功返回（答案 `17 × 23 = 391`）。
  - 带 `chat_template_kwargs.enable_thinking=true` 时响应很慢：约 **83–107 秒**才返回；60 秒超时会误判失败。
  - 返回 `reasoning_content` + 最终 `content`，`Content-Type: text/event-stream`。
- **部分模型 404**：`google/gemma-3-4b-it`、`google/gemma-3-12b-it` 返回结构化错误：
  ```
  HTTP 404 application/problem+json
  {"status":404,"title":"Not Found","detail":"Function '<uuid>': Not found for account 's6_...'"}
  ```
  这是该模型 function 对该账号不可用（不是整个账号无推理权限——qwen 能通）。
- **部分模型超时**：`nvidia/nemotron-3.5-bolt-e4b`（`stream:true`）40 秒内无响应；可能同样需要更长等待或该模型不可用。
- 之前出现的纯文本 `404 page not found` 是面板 `test-all` 误剥模型 vendor 前缀的 bug（已修，提交 `557b1a8`）；NVIDIA 要求完整 `vendor/model` 作为 `model` 字段。
- 相关论坛：
  - https://forums.developer.nvidia.com/t/404-page-not-found-on-v1-chat-completions-personal-org-missing-public-api-endpoints-permission/381555
  - https://forums.developer.nvidia.com/t/404-function-not-found-for-v1-chat-completions-on-personal-organization/381419
  - https://forums.developer.nvidia.com/t/nvidia-api-chat-completions-timeout-and-404-function-not-found/388321
