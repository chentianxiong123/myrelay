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

- `GET https://integrate.api.nvidia.com/v1/models`：**200 正常**，返回 33 个模型（含 `minimaxai/minimax-m3.1-flash`、`moonshotai/kimi-k3.1-pro`、`nvidia/nemotron-*`、`z-ai/glm-5.3-flash` 等）。
- 用**完整模型 ID**（例如经网关 `nvidia/google/gemma-3-4b-it`）调用 `POST https://integrate.api.nvidia.com/v1/chat/completions` 返回：
  ```
  HTTP 404
  Content-Type: application/problem+json
  {"status":404,"title":"Not Found","detail":"Function '<uuid>': Not found for account 's6_<...>'"}
  ```
  部分模型（如 `nvidia/nemotron-3.5-bolt-e4b` 流式）可能长时间无响应/超时。
- **注意此前误判**：面板 `test-all` 的模型前缀剥离 bug 会把 `minimaxai/minimax-m3.1-flash` 误剥成 `minimax-m3.1-flash`，导致上游只回纯文本 `404 page not found`。已修复为仅剥离「模板名前缀」。修复后完整 ID 返回的是上面的 `Function ... Not found for account`。
- **原因（参考官方论坛同类案例）**：NVIDIA Personal Organization 未开通 **Public API Endpoints / hosted inference** 权限；`Function ... Not found for account` 就是该权限缺失的响应；与 key 是否有效、模型 ID 是否正确无关（`/models` 公开无鉴权，能通不证明有推理权限）。
  - https://forums.developer.nvidia.com/t/404-page-not-found-on-v1-chat-completions-personal-org-missing-public-api-endpoints-permission/381555
  - https://forums.developer.nvidia.com/t/404-function-not-found-for-v1-chat-completions-on-personal-organization/381419
  - https://forums.developer.nvidia.com/t/requesting-public-api-endpoints-activation-404-error-on-chat-completions/388325
- 需要到 NVIDIA Build 账号/Organization 设置申请开通 Public API Endpoints，或换有权限的账号/key。
- 另注意：模型 ID 必须保留完整 `vendor/model` 前缀（如 `nvidia/nemotron-...`）；若网关/客户端剥掉 `nvidia/` 前缀，也会出现 404（参考 openclaw#71552）。我们当前 `openai` 模板会原样发送完整 model。
- 参考同类项目（都用同一基址 `https://integrate.api.nvidia.com/v1` + `/chat/completions`）：
  - `ak-a-ra/nvidia-api-proxy`
  - `poasz/nvidia-nim-proxy`
