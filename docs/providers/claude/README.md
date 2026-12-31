# 上游渠道：`claude`

> 实现类型：`anthropic` · 配置文件：`config.json` → `templates.claude` / `instances[*].template="claude"`

## 概览

- 实现源码：`src/providers/anthropic.ts（+ src/protocols/claude.ts 相关转换）`
- 上游地址：`（模板默认/无）`
- 额度层级：`未标注`
- 本地实例数：0（启用 0）
- 申请密钥：https://claude.ai

## 模型

（未在模板中静态配置模型；由上游目录/动态刷新决定）

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | OAuth Token | 是 | 是 | 点「浏览器登录」用 Claude 账号授权；登录后复制地址栏 URL 粘回 |

## 上游特性

### 上游特性（Anthropic Claude Messages 协议转换）

- 端点：`{upstream}/v1/messages`（默认 `https://api.anthropic.com/v1/messages`；也用于 MiniMax Anthropic 兼容端点等）。
- 认证：`x-api-key: <key>`（不是 Bearer），必带 `anthropic-version: 2023-06-01`。
- 双向转换：
  - 请求：OpenAI messages → Claude messages；system 抽到顶层；tool_calls → tool_use blocks、role=tool → user/tool_result、image_url → Claude image/base64/url；
  - 响应：Anthropic SSE 事件 → OpenAI SSE chunk（客户端无感）；非流式/流式均处理。
- 免费/付费额度与错误由上游决定；401/403/429 按通用冷却规则处理。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
