# 上游渠道：`blockrun`

> 实现类型：`openai` · 配置文件：`config.json` → `templates.blockrun` / `instances[*].template="blockrun"`

## 概览

- 实现源码：`src/providers/openai.ts`
- 上游地址：`https://blockrun.ai/api/v1`
- 额度层级：`free`
- 本地实例数：1（启用 1）
- 免密钥：是（noKeyRequired）
- 申请密钥：（匿名免 key）

## 模型

```
nvidia/nemotron-3-super-120b
nvidia/nemotron-3-nano-omni-30b-a3b-reasoning
poolside/laguna-xs-2.1
thinkingmachines/inkling-2-small
nvidia/nemotron-3.5-lightning
nvidia/nemotron-3-ultra-550b
nvidia/nemotron-3.5-bolt
nvidia/minimax-m3.1-flash
stepfun/step-5-preview
```

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | API 密钥（可选） | 否 | 是 | |

## 上游特性

### 上游特性（通用 OpenAI 兼容渠道）

- 协议：标准 OpenAI Chat Completions 兼容。`POST {upstream}/chat/completions`，`Authorization: Bearer <apiKey>`（apiKey 可空）。
- 请求体透传（只覆盖 model），上游响应流（JSON / SSE）原样透传；采集 `content-type` / `retry-after`（及常见 ratelimit reset 头）。
- 无特殊协议转换/无自定义 TLS 指纹（直连走 Bun fetch，HTTP/SOCKS5 代理和 ipFamily 由 `src/net.ts` 统一处理；ECH 出口可用 `ech`）。
- 失败归因交给 Router/Gateway：出口连通失败 → `exitHealth`；HTTP 错误（含 429）→ 按冷却规则/retry-after 冷却 `(实例,出口)` 或实例；支持池内换出口重试。

- 说明：BlockRun 匿名免费层：upstream 必须是 https://blockrun.ai/api/v1（api.blockrun.ai 要 key）。9 个 free 模型（billing_mode=free）；429 Free model capacity exhausted 是免费池瞬时容量占满，重试或换出口即可。官方称不公布限速/日额度；免费主机可能用 prompt 改进服务，勿发敏感数据。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
