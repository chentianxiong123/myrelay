# 上游渠道：`codebuddy`

> 实现类型：`codebuddy` · 配置文件：`config.json` → `templates.codebuddy` / `instances[*].template="codebuddy"`

## 概览

- 实现源码：`src/providers/codebuddy.ts（+ buddy-growth.ts）`
- 上游地址：`https://copilot.tencent.com/v2`
- 额度层级：`free`
- 本地实例数：1（启用 0）

## 模型

```
glm-5.2
minimax-m3
```

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | OAuth Token / 密钥 | 是 | 是 |  |
| `realm` | 区域 | — | — | 国内版 copilot.tencent.com 有签到/成长任务；国际版 www.codebuddy.ai 无成长体系 options=[{"value": "cn", "label": "国内版"}, {"value": "intl", "label": "国际版"}] |

## 面板动作（actions）

- `growth`：刷新成长中心（group=签到）
- `resource`：额度余额（group=积分）
- `checkin_status`：签到状态（group=签到）
- `checkin`：每日签到（group=签到，mutating=true）
- `claim_gift`：领取新手礼包（group=积分，mutating=true）
- `tasks`：任务列表（group=任务）
- `task_claim`：领取任务奖励（group=任务，mutating=true）
- `streak`：连签状态（group=签到）
- `lottery_chances`：抽奖次数（group=积分）
- `lottery_draw`：抽奖一次（group=积分，mutating=true）

## 上游特性

### 上游特性（CodeBuddy / WorkBuddy，腾讯）

- 端点：国内 `https://copilot.tencent.com/v2/chat/completions`；国际 `https://www.codebuddy.ai/v2/chat/completions`（实例 `realm` 选 cn/intl）。
- **强制流式**：非流式会 400 `code 11101`，模板强制 `stream=true`；上游永远返回 SSE。
- **CLI 指纹头**：`X-IDE-Version`（默认 2.109.2，可 `ide_version` 覆盖）、`X-Agent-Intent`、`X-Conversation-ID`、`X-Conversation-Request-ID`、`X-Conversation-Message-ID`、`X-B3-*`/`B3`、`x-stainless-*`（Stainless SDK 指纹）、`prompt_cache_key`（前缀缓存）。
- 认证：OAuth 设备流换取 accessToken（Bearer）。
- 免费额度/成长：每日签到 `/v2/billing/meter/daily-checkin`、新手礼包；模板/实例 actions 支持 growth、resource、checkin、checkin_status、claim_gift、tasks、task_claim、streak、lottery_chances、lottery_draw（国内版；国际版无成长体系）。
- 错误码归类：401 凭证失效；402 / 14018 额度耗尽；6004 模型限流；11102 无此模型；11128 渠道未获批（风控）；11101 非流式被拒。
- 模型默认：auto / hy3 / glm-5.3 / glm-5.2 / glm-5.1 / glm-5v-turbo / kimi-k3-1 / kimi-k2.7 / kimi-k2.6 / minimax-m3 / deepseek-v4-pro / deepseek-v4-flash。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
