# 上游渠道：`cloudflare`

> 实现类型：`cloudflare` · 配置文件：`config.json` → `templates.cloudflare` / `instances[*].template="cloudflare"`

## 概览

- 实现源码：`src/providers/cloudflare.ts`
- 上游地址：`https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1`
- 额度层级：`free`
- 本地实例数：1（启用 1）
- 申请密钥：https://dash.cloudflare.com/profile/api-tokens

## 模型

```
@cf/openai/gpt-oss-120b
```

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `accountId` | Account ID | 是 | 否 |  |
| `apiKey` | API Token | 是 | 是 |  |

## 上游特性

### 上游特性（Cloudflare Workers AI）

- 端点：`https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1/chat/completions`（OpenAI 兼容）。
- 认证：`Authorization: Bearer <Cloudflare API Token>`；`accountId` 由实例字段优先，其次模板 `upstream` 路径解析。
- 免费额度：约 10,000 Neurons/天，不训练数据、无地区限制（以 Cloudflare 官方为准）。
- 只做 OpenAI 请求透传 + 响应流透传/错误分类；支持代理出口、ipFamily。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
