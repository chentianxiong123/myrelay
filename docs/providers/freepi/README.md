# 上游渠道：`freepi`

> 实现类型：`freepi` · 配置文件：`config.json` → `templates.freepi` / `instances[*].template="freepi"`

## 概览

- 实现源码：`src/providers/freepi.ts`
- 上游地址：`https://api.freepi.ai`
- 额度层级：`未标注`
- 本地实例数：1（启用 0）

## 模型

```
particle
deepseek-v4.1-flash
glm-5.3-flash
```

## 凭证字段

（无显式字段；默认 apiKey）

## 上游特性（对齐最新 pingmike2/freepi2api 2026-12-23 + freepi-bridge v0.2.7）

- 端点：`POST https://api.freepi.ai/v1/chat/completions`（OpenAI chat 格式，支持 SSE）。
- 最新参考：`pingmike2/freepi2api`（Cloudflare Worker，2026-12-22 更新）与 `ihsan-ramadhan/freepi-bridge`（Rust，v0.2.7，2026-12-26 更新）。
- **chat 请求头**（最新）：
  - `Authorization: Bearer <JWT>`
  - `x-session-id`：实例级稳定 UUID（广告与 chat 必须共享）；
  - `x-client-version`：从 `/client-version` 读 `min`/`latest` 取高者；fallback floor **0.6.45**（12h 缓存，426 强制重读）；
  - `x-turn-id`：每个 turn 新 UUID（warm 与 chat 共享同一 turn）；
  - `x-ad-context: "none"`（0.6.44 CLI 的 opt-out 值，关闭推广尾巴）；
  - **不再发送旧版 `x-freepi-ad-token`**（参考实现已移除）。
- **/ads/next 请求头**（0.6.18 CLI 指纹）：除上述 bearer/session/turn/version 外，还带
  `x-client-os`、`x-client-arch`、`x-client-locale`、`x-client-timezone`、`x-ad-layout: "2"`、`x-ad-trigger: "user_message"`，以及 base64url(JSON `{user, assistant}`) 的 `x-ad-context`（取最后一条 user + 最后一条 assistant，各截 1000 字符，编码后上限 4096）。
- **广告门流程**：`ads/next?slot=banner` → 若 `imp_url` 含 `trygravity.` 则 GET 曝光像素 → `POST /ads/impression`（`ad_id` / `click_token` / `imp_fired`，带 `x-session-id`）→ 等 400ms 再发 chat；403 `ads_required` 自动 rewarm + 重试一次；假 200（`prompt_tokens:0` + `shows ads`）rewarm 800ms 重试；假 200 `out of date` 重读版本重试。
- **426 双语义**：可能是版本低于 min，**也可能 x-session-id 被上游拉黑**（被拉黑 session 对全部模型拒绝）；最新 worker 在 426 时重读 `/client-version` **并换新 session-id** 再重试一次（本模板已对齐）。
- **并发门**：免费层一次仅 1 请求：429 `{"code":"concurrent"}` / 409/429 `concurrent_session`（账号最多 4 个 CLI 会话坑）；模板按实例内部串行队列排队，并在撞门时调 `POST /session/reset` + rewarm + 等 1.2s 重试。
- **容量门**：409 `model_at_capacity` → 先 rewarm 再试，仍满则降级到 `/client-version` 的 `default_model`（缺省取目录第一个可用模型，不限于 free_unlimited）。
- **模型目录**：`/client-version` 返回的 `models` 里过滤 `unavailable:true` 后全部暴露（不再只筛 `free_unlimited`；带 usage 倍率的模型会按 credits 扣）。`default_model` 缺失时取第一个可用模型。
- **版本元数据请求**：带 `user-agent: freepi-cli-watch/1.0` + Bearer。
- 响应侧仍保留推广文案剥离（不可见 Unicode + `Using free-pi ...` 尾巴）作为兜底；正常 chat 已通过 `x-ad-context: none` 避免注入。
- 上游有广告曝光对价逻辑：模板按官方 CLI 流程上报曝光，但不伪造终端渲染。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
