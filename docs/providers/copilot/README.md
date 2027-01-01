# 上游渠道：`copilot`

> 实现类型：`copilot` · 配置文件：`config.json` → `templates.copilot` / `instances[*].template="copilot"`

## 概览

- 实现源码：`src/providers/copilot.ts`（+ `src/providers/oauth-device.ts` GitHub Device Flow）
- 上游地址：`https://api.github.com/copilot_internal/v2/token` 换票；对话 base 由 Copilot token 的 `proxy-ep` 推导（缺省 `https://api.individual.githubcopilot.com`）
- 额度层级：`free`（由 GitHub Copilot 订阅/账号额度决定）
- 本地实例数：1（启用 0）
- 免密钥：否（GitHub OAuth Token，浏览器 Device Flow 获取）
- 申请/登录：https://github.com/features/copilot

## 模型

```
gpt-5.3-codex
gpt-5.6-luna
gpt-5.6-sol
claude-sonnet-4.6
claude-opus-4.6
claude-haiku-4.5
```

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | GitHub OAuth Token | 是 | 是 | 点「浏览器登录」走 GitHub Device Flow，token 自动写回 |

## 上游特性

### 上游特性（GitHub Copilot）

- **OAuth Device Flow**（参考 whtsky/copilot2api、StarryKira/copilot2api-go）：
  - Device：`POST https://github.com/login/device/code`（`client_id=Iv1.b507a08c87ecfe98`，`scope=read:user`）
  - Token：`POST https://github.com/login/oauth/access_token`，`Accept: application/json`
  - 得到 GitHub access token 存实例 `apiKey`；面板点「浏览器登录」自动完成。
- **Copilot 短期 token 交换**：请求前 `GET https://api.github.com/copilot_internal/v2/token`
  - 头：`Authorization: Bearer <githubToken>`、`User-Agent: GitHubCopilotChat/0.58.0`
  - 响应：`{token, expires_at, refresh_in, endpoints:{api}}`；`token` 形如 `tid=...;exp=...;proxy-ep=proxy.individual.githubcopilot.com;sku=...`
  - base URL：`proxy-ep` 的 `proxy.` 换成 `api.`（缺省回退 `endpoints.api` / `https://api.individual.githubcopilot.com`）
  - 缓存：**仅内存**，到期前 5 分钟刷新（不落盘）；若实例 `apiKey` 直接给 Copilot token（`tid=`/`proxy-ep=`）则跳过交换。
- **对话端点**：`POST {base}/chat/completions`（OpenAI 兼容，流式/非流式原样透传）；另有 `POST {base}/embeddings`（模板实现 `embed`）。
- **必需请求头**（参考 whtsky/copilot2api `internal/copilot/headers.go`）：
  - `Authorization: Bearer <copilotToken>`
  - `User-Agent: GitHubCopilotChat/0.58.0`
  - `Editor-Version: vscode/1.120.0`
  - `Editor-Plugin-Version: copilot-chat/0.58.0`
  - `Copilot-Integration-Id: vscode-chat`
  - `Openai-Intent: conversation-agent`
  - `X-Github-Api-Version: 2026-06-01`
  - `X-Request-Id: req_<32hex>`
- 失败归因：换票 HTTP 错误原样返回（401/403 可被无效密钥隔离规则命中），网络错误 → 502 + `transport`；上游返回的 `retry-after` 透传冷却。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
