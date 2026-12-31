# OpenCode Zen 免费层调研与实现记录（2026-12）

本文记录对最新 `opencode2api` 类项目的调研结论、上游限流机制、以及 myrelay 已对齐/未对齐的实现点。

## 1. 参考项目（按时间）

| 项目 | 说明 | 最后更新 |
|---|---|---|
| `jasonxu114514/opencode2api` | 1594★，最新参考实现；WARP 出口池、per-request projectID、canonical session、v1/v2 lane | 2026-12-04 |
| `6Kmfi6HP/opencode2api` | 早期版本 v0.15.2；429 时轮换 sessionID+projectID | 2026-11-15（较旧） |
| `Userluckytian/opencode2api_enhance` | 增强/多厂商方向 | 2026-12-31 |

## 2. 上游免费额度的真实机制

- **免费层额度按出口 IP 记账**（IPv6 按 `/64` 一个配额范围），不是按 API key / 账号 / session。
  - 官方 issue #60991：`Free-tier quota is IP-bucketed, not account-bucketed`，schema 有 `IpRateLimitTable`（dailyCount/lifetimeCount keyed by IP）。
  - 官方 #58284：新建 API key 依然同样的 `FreeUsageLimitError`。
  - 官方 #59387：免费模型只面向 OpenCode 客户端；其他客户端/proxy/直连 API 不可用；即使订阅 Go，用 `-free` 模型仍吃免费限额。
  - 官方 #59027：同一账号/key/IP 用 curl 直接打 `/inference/openai/v1/chat/completions` 也 429 + `retry-after`。
- 因此：**带 key 打 `-free` 模型仍然 429，不是 key 泄露**；key 只在对应付费/Go 通道和付费模型上有效。
- 参考旧版在 429 时旋转 `sessionID + projectID`（认为限流按身份组合归因）；最新实践认为核心是出口 IP，projectID 每次请求随机（避免共享 project 桶），出口 IP 才需要轮换。
- `retry-after` 是近似剩余时间（实测约 60–75 分钟窗口，逐秒递减但有 ±几十秒~数分钟抖动）；myrelay 按 `(实例, 出口)` 记录冷却并换出口重试。

## 3. 两条 lane 与请求形状

| lane | 上游 | 请求形状 | myrelay |
|---|---|---|---|
| 匿名免费层 | `https://opencode.ai/inference/openai/v1` | v2（2.x CLI）：env+skills 系统提示、13 工具、UA `opencode/latest/<ver>/cli`、四 session 头、x-opencode-project | ✅ 已实现 |
| Zen 带 key | `https://opencode.ai/zen/v1` | v1（1.19.3）：完整官方 prompt、11 工具、UA `opencode/1.19.3 ai-sdk/provider-utils/4.0.23 runtime/bun/1.3.14`、`x-opencode-request`（msg_ 升序时间戳） | ✅ 已实现（`oc_sk_` 裸 key 或 `zen:` 前缀自动走 Zen） |
| Go 订阅 | `https://opencode.ai/zen/go/v1` | v2 | ❌ 按需求暂不实现 |

关键请求细节：
- session ID：`ses_` + 12 hex 反转时间戳（`~(ms*0x1000+counter)` 低 48 位）+ 14 base62；时间戳必须落在合理窗口（hash 出 1970 会 429），进程 salt 重启换新。
- project ID：每个请求随机 40-hex（客户端显式提供则保留/哈希成 40hex）；免费层按 project+出口记账。
- v2 头：`x-opencode-session` / `x-session-affinity` / `x-session-id` = root，`x-opencode-session-id` = child，带 `traceparent`/`b3`，不带 `x-opencode-request`。
- 工具：客户端工具改名为 `mcp_<digest>` + NBSP 描述，追加官方工具集；标题请求不注入工具/提示，429 时本地生成标题兜底。
- 易变 `<total_tokens>...</total_tokens>` 计数块发送前剥离，保持前缀缓存稳定。
- 重试时间解析：`retry-after` / `x-ratelimit-reset` / `ratelimit-reset` / `x-rate-limit-reset`，支持秒、HTTP 日期、Unix 秒/毫秒时间戳。

## 4. 已落地的对齐改动（myrelay）

- `projectID` 每请求随机 40-hex（`mintProjectID`）
- v2 parent/child session 头区分；session 信号优先级对齐最新参考
- 新增 Zen v1 lane（`/zen/v1`）：v1 prompt、11 工具、AI SDK UA、`x-opencode-request` msg_ 升序 ID
- 剥离 `<total_tokens>` 易变计数块
- 标题请求 429/403 本地兜底（JSON/SSE 200）
- `retry-after` 多限流头/时间戳格式解析
- 429 同请求内换下一个池出口 + `(实例,出口)` 按真实 retry-after 冷却；不持久化（内存态）

## 5. 实测记录

- 全池扫描（ikuuu 7 + NoMoreWalls 185 + ermaozi 576 + Au1rxx 1995 = 2763）：
  2475 个返回 429（FreeUsageLimitError，retry-after 3600–4499s），288 个传输失败（502/超时）；可用 0。
- 多模型测试（oz-v4 直连）：
  - `deepseek-v4.1-flash-free` / `big-pickle` / `mimo-v2.6-flash-free` / `hy4-flash-free` / `iceman-free` → 均 429
  - `seaglass-alpha-free` → 410 deprecated
  - `flint-40b-free` → 400 Model is unavailable
- key vs 直连 IPv4 配对测试：两者都 429，retry-after 都在 ~60–71 分钟波动；Zen v1 lane 实测同样 429 FreeUsageLimitError。
- 同出口连续 5 次每隔 60s：retry-after 4148 → 4011 → 4027 → 3899 → 3814s，约 1:1 递减（±抖动）。
- 标题请求：修复前 429；修复后本地返回 200。
- 泄露排查：key 在 `logs/`、`backup/`、`/tmp`、`bridge*.log`、shell history 中 0 命中；`config.json` 权限收紧为 `600`。

## 6. 仍可继续对齐的点

1. Go lane：`go:` 前缀 + `https://opencode.ai/zen/go/v1`（v2 形状）；按当前需求暂不做。
2. 模型目录：最新参考从 `/inference/v1/models` + models.dev 动态刷新并过滤 deprecated/不可用模型；myrelay 目前靠 config 静态 models。
3. 传输指纹：最新参考用 uTLS 逐字节复刻 Bun/BoringSSL ClientHello + 自研 HTTP/1.1 头序客户端；myrelay 目前走 Bun/wreq-js。
4. 更完整的标题/空流降级与 key pool 健康管理（冷却/拉黑/加权）。
