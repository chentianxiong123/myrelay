# 上游渠道：`trae`

> 实现类型：`trae` · 配置文件：`config.json` → `templates.trae` / `instances[*].template="trae"`

## 概览

- 实现源码：`src/providers/trae.ts（+ trae-growth.ts、trae-oauth.ts、src/protocols/trae.ts）`
- 上游地址：`（模板默认/无）`
- 额度层级：`未标注`
- 本地实例数：0（启用 0）
- 申请密钥：https://www.trae.cn

## 模型

```
deepseek-v4.1-flash
glm-5.3-flash
Doubao-Seed-2.1-Turbo
```

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | Trae Access Token | 是 | 是 | 国内版走 Cloud-IDE-JWT，国际版走 Bearer；令牌格式不同，别混用 |
| `realm` | 区域 | — | — | 国内版才有每日签到（ug 接口）；国际版签到接口 404 options=[{"value": "cn", "label": "国内版"}, {"value": "intl", "label": "国际版"}] |

## 面板动作（actions）

- `growth`：刷新成长中心（group=签到）
- `checkin_status`：签到状态（group=签到）
- `checkin_claim`：领取签到积分（group=签到，mutating=true）
- `entitlement`：权益/额度（group=积分）
- `pay_status`：套餐状态（group=积分）

## 上游特性

### 上游特性（Trae IDE 数据面，源码级对接）

- 端点：`POST {core}/api/ide/v1/llm_raw_chat`（模型列表 `/api/ide/v1/model_list`）；core 主机：国内 `https://trae-api-cn.mchost.guru`，国际 `core-normal.traeapi.us` / `core-normal.trae.ai` / `coresg-normal.trae.ai`。
- 鉴权：`x-ide-token` + `Authorization` 同一 access token；国内前缀 `Cloud-IDE-JWT`，国际 `Bearer`，且国际版必须带当前客户端版本头（否则 4015 风控）。
- 不需要 COSY 签名；`X-App-Id`、`x-plugin-channel: icube-ai` 等头照官方 IDE。
- 上游永远返回 SSE（`event: output / token_usage / done`），模板转成 OpenAI SSE。
- 免费额度：国内个人 Free 每月登录送 500 积分 + 每日签到；国际版无签到（ug 接口 404）。
- 成长 actions：growth / checkin_status / checkin_claim / entitlement / pay_status；签到端点在 `api.trae.cn`（国际 404 如实报错）。
- 模型默认：deepseek-v4.1-flash / glm-5.3-flash / Doubao-Seed-2.1-Turbo。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
