# 上游渠道：`freebuff`

> 实现类型：`freebuff` · 源码：`src/providers/freebuff.ts` · 对齐 `pingmike2/freebuff2api-wokers` v1.8.12（2026-12-31）

## 概览

- 上游：`https://www.codebuff.com`（`/api/v1/...`）
- 认证：`instance.apiKey` = `FREEBUFF_TOKEN`（Bearer）
- 默认模型（11 个，取自 Codebuff `freebuff-models.json`；也可在 config.models 覆盖子集）：
  `mimo/mimo-v2.5`（默认）、`minimax/minimax-m3`、`openai/gpt-5.6-luna`、
  `deepseek/deepseek-v4-pro`、`deepseek/deepseek-v4-flash`、`z-ai/glm-5.2`、
  `poolside/laguna-s-2.1`、`openrouter/poolside/laguna-s-2.1`、`crof/kimi-k3-eco`、
  `anthropic/claude-fable-5`、`meta/muse-spark-1.2-contributor`

## 上游协议与计费特性

- **session 计费**：`POST /api/v1/freebuff/session` 创建会话即扣 Freebucks（每日钱包）；1 小时有效，期间复用不扣；`DELETE /session` 异步退款。
  - `POST` 头：`x-freebuff-model`、`x-freebuff-instance-id`（客户端预生成 UUID）；`GET` 带 `x-freebuff-include-unused-rate-limits: 1`。
  - 200 `status: queued` 会轮询 `GET /session`（最多 8×1.5s）；409 `model_locked` 会 GET 当前 session → DELETE → 重试 POST 一次。
  - 缓存键 `token:sessionModel`，剩余 >60s 复用；本模板内存缓存不落盘。
- **agent-runs**：chat 前 `POST /api/v1/agent-runs` START root agent（模型映射 agentId），再 START `context-pruner` 子 run（`ancestorRunIds:[rootRunId]`）；runId 缓存 10 分钟。
- **chat 请求**：`POST /api/v1/chat/completions`，头 `Authorization: Bearer <token>`、`User-Agent: ai-sdk/openai-compatible/1.0.25/codebuff`、`x-freebuff-instance-id`；**不发送** `x-freebuff-acting-user-id`（实测会 409 session_superseded）。
- **外域指纹伪装**：
  - system 必须以 `You are Buffy, the strategic coding assistant.` 开头，并加 `cache_control:{type:"ephemeral"}`；
  - 剥离 Claude Code/Anthropic CLI 身份短语（`You are Claude Code`→`You are a coding assistant` 等）；
  - developer→system；客户端工具统一加 `mcp__` 前缀 + 注入 `decide` 签名工具；响应侧还原工具名；
  - `reasoning_effort` 按模型表 clamp-down（如 deepseek-v4-flash 只接受 low/high/max）。
- **payload 元数据**：`codebuff_metadata: { freebuff_instance_id, freebuff_reasoning_effort?, trace_session_id, run_id, client_id, cost_mode: "free" }`；强制 `stream:true` + `stream_options.include_usage:true`，没传 stop 时默认 `['"cb_easp"']`，`provider:{data_collection:"deny"}`。
- **错误**：`410/model_unavailable` 映射为 400 `unsupported_model`（全局失败不重试）；`428 waiting_room_required`/`409 session_superseded`/`502 session_model_mismatch` 会删 session 强制重建重试一次；429 会从响应体 `retryAfterMs` 或 `Retry-After` 透传冷却。
- **计费/额度**：Freebucks 每日钱包，太平洋午夜（北京时间 15:00）重置；新号 `limited` 档约 25 点/天，US/CA/GB/AU 等 22 国出口可能 `full`；出口地区/账号信任度由上游决定。同账号免费层并发=1，模板按实例串行排队。
- 广告链在新版 worker 已移除（旧版曾做 ads/next + impression）。

## 配置字段

| 字段 | 说明 |
|---|---|
| `apiKey` | `FREEBUFF_TOKEN`（必填，secret） |
| `upstream` | 默认 `https://www.codebuff.com` |
| `models` | 默认 11 个模型；可只留子集 |

## 通用网关行为

- 模型路由：`freebuff/<model>` 或裸模型名。
- 出口/冷却/额度：与其他模板共用 myrelay 的 exit/proxyPool、exitHealth、pairHealth、quotaRules；运行态内存不落盘。
- **注意**：同一 Freebuff 账号的 session 与唯一实例绑定；不要同一账号多实例并发（上游单会话限制）。
