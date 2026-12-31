# 上游渠道：`opencodezen`

> 实现类型：`opencodezen` · 配置文件：`config.json` → `templates.opencodezen` / `instances[*].template="opencodezen"`

## 概览

- 实现源码：`src/providers/opencodezen.ts（+ src/opencode/cli/*）`
- 上游地址：`https://opencode.ai/inference/openai/v1`
- 额度层级：`free`
- 本地实例数：4（启用 4）
- 免密钥：是（noKeyRequired）

## 模型

```
deepseek-v4.1-flash-free
```

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | API 密钥（可空） | 否 | 是 |  |

## 上游特性

### 上游特性（opencodezen / Zen 免费层）

- **两条 lane**（按 apiKey 自动选择）：
  - 无 key / `public` → 匿名免费层 `https://opencode.ai/inference/openai/v1`（v2 CLI 形状：`<env>`+skills 系统块、13 工具、UA `opencode/latest/<version>/cli`、四 session 头、`x-opencode-project`、不带 `x-opencode-request`）。
  - 裸 `oc_sk_...`/`sk-...` 或 `zen:<key>` → Zen v1 lane `https://opencode.ai/zen/v1`（1.19.3 AI SDK UA、完整官方 prompt、11 工具、`x-opencode-request` 升序 msg_ 时间戳、不带 `x-session-affinity`/`x-session-id`）。
  - `go:<key>`：Go lane `/zen/go/v1` 尚未实现（当前按 Zen 处理，勿依赖）。
- **免费层额度按出口 IP 记账**（IPv6 按 `/64`）；key 不会让 `-free` 模型绕过限额；429 `FreeUsageLimitError` 用上游 `retry-after` 作为真实冷却。
- **session ID**：`ses_` + 12 hex `~(ms*0x1000+counter)` 低 48 位（合理时间窗口/进程 salt）+ 14 base62；**projectID** 每个请求随机 40-hex（客户端显式给则保留/哈希）。
- 请求体：客户端工具改名为 `mcp_<digest>` + NBSP 描述，追加官方工具集；剥离 `<total_tokens>` 易变计数；标题请求 429/403 时本地生成标题返回 200。
- 详细调研/实测：`docs/opencode-zen-免费层调研与实现.md`。

关联文档：`docs/opencode-zen-免费层调研与实现.md`、`docs/internal/opencode-429-指纹与UA排查.md`。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
