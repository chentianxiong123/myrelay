# opencode.ai 429（FreeUsageLimitError）指纹与 UA 排查记录

> 技术理念沉淀。来源：opencodezen 模板接入 opencode.ai 时遇到的 `FreeUsageLimitError`（HTTP 429）排查。
> 结论已落地：**429 的闸门是 User-Agent 版本，不是 TLS/浏览器指纹**。探针（`poc/wreq_*.mjs`）已退役删除。

## 现象

- 经 `opencodezen` 模板请求 `opencode.ai/inference/openai/v1/chat/completions`，稳定返回 **HTTP 429 `FreeUsageLimitError`**，尽管请求体/提示词/会话均正确。
- 匿名免费额度（hy4-flash-free / mimo-v2.6-flash-free）也 429，说明不是账号额度问题。

## 排查方法（wreq 指纹探针）

用 `wreq-js`（可指定浏览器指纹的 fetch 库）重放**真实抓包**，隔离变量：

1. **抓包存 fixture**：捕获一次真实请求 → 头 + 体 存到 `/tmp/zenprobe/wire_meta.json`（`meta.h` = 请求头，`meta.b` = 请求体）。
2. **换浏览器指纹重放**：`wreq-js` 以 `browser: 'chrome_149' / 'chrome_131'`、`os: 'linux'` 重放，看不同 TLS/JA3 指纹的反应。
3. **自建 TLS cipher 列表**：`wreq_buncipher` 用自定义 `cipherList` 造会话再重放，看加密套件是否被拦。

## 结论

| 变量 | 结果 |
|---|---|
| 请求体 / prompt / session | 正常，非根因 |
| 浏览器指纹（chrome_149 / 131） | 都 200，**指纹不是闸门** |
| **UA 版本** | `opencode/latest/2.1.1/cli` → **429**；`2.2.3` / `2.3.0` → **200** |

**根因：UA 版本过旧。** 指纹、body、prompt 全部正常，唯一卡点是 UA 版本号。

## 落地修复

- 模板默认 UA 提升到 `opencode/latest/2.3.0/cli`。
- config 里 `user_agent` 设为 `2.3.0`。
- 改后实测 200，匿名免费额度可用。

## 探针为何退役

- 打线上端点（opencode.ai），依赖免费额度，**非确定性**，不适合当回归测试。
- 依赖未提交的 fixture（`/tmp/zenprobe/*.json`，临时目录，随时丢），导致 `bun test` 假失败。
- 一次性问题已解决，故删除 `poc/wreq_test.mjs`、`poc/wreq_buncipher.mjs`。

## 可复用经验

- **429 优先怀疑 UA / 指纹类「客户端身份」闸门**，而不是额度或 body——免费端点常用 UA 版本做风控/灰度。
- **隔离变量法**：抓真实请求做 fixture，逐项换（指纹 / UA / cipher / body），锁定唯一闸门。
- 这类探针只在排查时用，**不进测试套件**。
