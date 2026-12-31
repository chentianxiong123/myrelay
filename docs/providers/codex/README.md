# 上游渠道：`codex`

> 实现类型：`codex` · 配置文件：`config.json` → `templates.codex` / `instances[*].template="codex"`

## 概览

- 实现源码：`src/providers/codex.ts（+ src/protocols/responses.ts）`
- 上游地址：`（模板默认/无）`
- 额度层级：`未标注`
- 本地实例数：0（启用 0）
- 申请密钥：https://chatgpt.com

## 模型

（未在模板中静态配置模型；由上游目录/动态刷新决定）

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | OAuth Token | 是 | 是 | 点「浏览器登录」用 ChatGPT 账号授权；登录后浏览器跳 127.0.0.1 打不开，复制地址栏 URL 粘回 |

## 上游特性

### 上游特性（Codex / ChatGPT 后端 Responses API）

- 端点：`POST {upstream}/responses`，默认 `https://chatgpt.com/backend-api/codex/responses`（HTTP，非 WebSocket）。
- 认证：ChatGPT OAuth 登录得到 token，存实例 `apiKey`，`Authorization: Bearer <token>`。
- 协议转换：内部统一 OpenAI chat ↔ Responses API 双向转换（`src/protocols/responses.ts`）；非流式聚合成 chat JSON，流式把 Responses 事件转为 OpenAI SSE。
- 默认模型：gpt-5-codex / gpt-5.1-codex / codex-mini；免费额度由 ChatGPT 账号/OAuth 决定（如不可用，可改用其他渠道）。
- OAuth 登录：浏览器授权后复制回调 URL 粘回面板（`127.0.0.1` 回调在远端打不开）。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
