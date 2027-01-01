# 上游渠道：`aihorde`

> 实现类型：`openai` · 配置文件：`config.json` → `templates.aihorde` / `instances[*].template="aihorde"`

## 概览

- 实现源码：`src/providers/openai.ts`
- 上游地址：`https://oai.aihorde.net/v1`
- 额度层级：`free`
- 本地实例数：1（启用 1）
- 免密钥：是（noKeyRequired）
- 申请密钥：https://aihorde.net

## 模型

```
koboldcpp/Qwen3.5-4B
koboldcpp/Llama-3.2-3B-Instruct
koboldcpp/Qwen3-8B
Qwen/Qwen4-35B-A3B
Qwen/Qwen3.8-Flash-Next
koboldcpp/Qwen3.5-35B-A3B-heretic-v2
lmstudio/Qwen3.5-9B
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

- 说明：AI Horde：开源众包推理网络（志愿者 GPU）。OpenAI 兼容前端 oai.aihorde.net/v1；匿名 key 0000000000，最低队列优先级，注册用户靠 kudos 提优先级。无固定额度，受在线 worker 波动（503 no_eligible_worker 常见）。max_tokens 必须 >=16。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
