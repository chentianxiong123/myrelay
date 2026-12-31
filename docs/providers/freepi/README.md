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

## 上游特性

### 上游特性（freepi.ai 免费账号）

- 端点：`POST https://api.freepi.ai/v1/chat/completions`（OpenAI chat 格式，支持 SSE）。
- 请求头：`Authorization: Bearer <JWT>`、`x-session-id`、`x-client-version`、`x-turn-id`、`x-freepi-ad-token`（一次性广告令牌，取自 `/ads/next` 的 `click_token`）、`x-ad-context`。
- **广告门**：chat 前必须走完 ads/next → imp_url → ads/impression 上报曝光；没曝光会 403 `ads_required` 或 HTTP 200 假响应 "out of date"（prompt_tokens:0）；模板自动 warm + 400/800ms 重试 + 假 200 检测。
- **会话门**：免费层一次只允许一个请求（409/429 `code=concurrent`），模板按实例内部串行队列排队并保留 `/session/reset` 自愈。
- **版本门**：426 = x-client-version 低于下限（VERSION_FLOOR 0.6.35）；模板读取 `/client-version` 缓存 12h。
- **容量门**：409 `model_at_capacity` 自动降级 `default_model`。
- 模型：只暴露 free_unlimited（默认 particle / deepseek-v4.1-flash / glm-5.3-flash，目录动态刷新）；响应中会剥离 freepi 注入的推广文案。
- 上游有广告曝光对价逻辑，模板按官方 CLI 流程上报曝光但不伪造终端渲染。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
