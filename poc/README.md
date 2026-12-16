# `poc/` —— 429 结论的消融证据基线

> 记录时间：2026-12-04 ｜ 对应仓库：chentianxiong123/myrelay

这里的脚本是 **opencodezen 接入 opencode.ai 时 `FreeUsageLimitError`(HTTP 429)
的消融实验产物**，用来逐个变量钉死「到底是什么导致 429」。

**结论**（已固化到生产代码 `src/opencode/wire.ts` / `src/opencode/fingerprint.ts`）：

> **429 的闸门是 User-Agent 的版本，不是 TLS/浏览器指纹。**
> Bun 自带的 TLS 栈就够；system prompt（标题生成器那段）是必需的；
> cipher list 的**顺序**会影响通过率。

完整排查链路（含走过的弯路）见
[`docs/internal/OPENCODE-429-排查记录.md`](../docs/internal/OPENCODE-429-排查记录.md)，
结论提炼版见
[`docs/internal/opencode-429-指纹与UA排查.md`](../docs/internal/opencode-429-指纹与UA排查.md)。

---

## 文件与作用

| 文件 | 作用 | 现在能直接跑吗 |
|---|---|---|
| `bridge.py` | 可工作的反代桥（stdlib ThreadingHTTPServer + curl_cffi） | ✅ 读仓库根的 `wire_meta.json` |
| `probe.py` | 抓包用的探针，自行构造请求头/会话 | ✅ 自行造请求 |
| `cf.py` | Cloudflare 路径尝试 | ✅ |
| `min_bun.js` | 最小请求头基线（Bun fetch 直连） | ✅ |
| `ablate.js` | Bun 上的单变量对照（定位到 system prompt 是关键） | ⚠️ 需 fixture |
| `min_bun.js` / `bun_variants.js` / `ua_abl.js` | 最小头 / 变体 / **UA 消融**（关键突破点） | ⚠️ 需 fixture |
| `zen_bun_client.js` | Bun fetch 直连（通过）——证明 Bun 天然指纹对 | ⚠️ 需 fixture |
| `py_exact.py` | aiohttp / curl_cffi 精确重放（**失败 429**，作为反例） | ⚠️ 需 fixture |
| `curl_custom.py` | 关键突破：`impersonate('chrome')` + `setopt(SSL_CIPHER_LIST, BUN_CIPHERS)` | ⚠️ 需 fixture |
| `bench.py` | 并发实测：GIL 在 `curl.perform()` 期间释放，10/10 全 200 | ⚠️ 需 fixture |
| `replay.py` | 抓包后的重放对照 | ⚠️ 需 fixture |

（`wreq_test.mjs` / `wreq_buncipher.mjs` —— Node + wreq-js 的 Chrome profile 实验 ——
已退役删除，结论见上面的排查记录。）

## ⚠️ 关于 fixture：部分脚本需要重新抓包才能跑

抓包产物存在 `/tmp/zenprobe/`（`wire_meta.json` = 请求头+体，`wire.log` = 原始流）
或工作目录下的 `py_v2_headers.json` / `py_v2_body.json`。
**`/tmp` 会被系统清空，这些 fixture 已不在设备上**；`py_v2_*.json` 从未入库。

所以标了 ⚠️ 的脚本**现在直接跑会报文件不存在**。要重跑得先重新抓：

1. 用官方 CLI（`opencode run`）打一次真实请求，中途抓包；
2. 存成 `/tmp/zenprobe/wire_meta.json`（结构：`{"h": <请求头对象>, "b": <请求体 JSON 字符串>}`）；
   仓库根的 `wire_meta.json` 是同一结构的样本（`h` / `b` 两个键），可作格式参考；
3. `bench.py` / `curl_custom.py` 另需 `py_v2_headers.json` + `py_v2_body.json`。

> 这些脚本打的是**真实上游** `https://opencode.ai`，会消耗免费额度并可能触发风控。
> 想复现请控制频率，别批量跑。

## 为什么留着

TS 版是结论，`poc/` 是推导过程。**两者都在，仓库才站得住** ——
否则「为什么 UA 变了就能过、为什么 system prompt 不能删」就成了没有出处的口头结论。
