# 上游渠道：`deveco`

> 实现类型：`deveco` · 配置文件：`config.json` → `templates.deveco` / `instances[*].template="deveco"`

## 概览

- 实现源码：`src/providers/deveco.ts`
- 上游地址：`https://cn.devecostudio.huawei.com`
- 额度层级：`未标注`
- 本地实例数：1（启用 0）

## 模型

```
DeepSeek-V4.1-Flash-1017
```

## 凭证字段

（无显式字段；默认 apiKey）

## 上游特性

### 上游特性（华为 DevEco Code 内置免费模型）

- 端点：`POST https://cn.devecostudio.huawei.com/sse/codeGenie/maas/v2/chat/completions`（流式）；非流式 `/no-stream/chat/completions`。
- 认证：`authorization: Bearer <accessToken>` + `Chat-Id`（32 hex）+ `content-type`；可选 `Session-Id` / `lang`。
- token 管理：实例 `apiKey` 存长期 `jwtToken`；模板调用 `authrouter/auth/api/jwToken/check` 检查/刷新 accessToken（缓存 30 分钟，提前 5 分钟刷新；login UA 用 Chrome 131）。
- 协议细节：
  - SSE 帧前有 `id: N` 行，需剥离再透传；
  - 每帧都带 usage（不是只在末尾）；
  - 坏 token 返回 **HTTP 200 + 裸 JSON `{errorCode:4016}`**（不是 401）；
  - 未知模型静默回落 `deepseek-v4-flash`；
  - 消息 role 仅接受 function/user/assistant/system/tool，`developer` 会 400；
  - `tool_choice` 只接受 auto/none/required，对象形式会 400。
- 模型目录：动态刷新（`modelConfig`，TTL 5 分钟，默认 `DeepSeek-V4.1-Flash-1017`），自动过滤黑名单。
- 模板不伪造认证，只移植华为账号 OAuth/刷新流程（参考 opencode-deveco / DSH-Deveco2API）。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
