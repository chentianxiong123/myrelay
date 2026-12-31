# 上游渠道：`nous`

> 实现类型：`openai` · 配置文件：`config.json` → `templates.nous` / `instances[*].template="nous"`

## 概览

- 实现源码：`src/providers/openai.ts`
- 上游地址：`https://inference-api.nousresearch.com/v1`
- 额度层级：`未标注`
- 本地实例数：0（启用 0）
- 申请密钥：https://portal.nousresearch.com/api-keys

## 模型

```
meituan/longcat-2.0:free
meituan/longcat-2.5-preview:free
stepfun/step-5-preview:free
upstage/solar-mini4:free
stepfun/step-3.7-flash:free
poolside/laguna-s-2.1:free
poolside/laguna-xs-2.1:free
stealth/missingno
```

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | Nous Token | 是 | 是 | 点下面「浏览器登录」用免费账号授权（不用付款） |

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
