# Zen 免费层指纹直连实测（2026-11-28）

> **本文是 Python PoC 的实测报告**，属于推导过程。
> 生产实现已在 `src/`（TypeScript + Bun），两版结构对照见 **[ARCHITECTURE.md](./ARCHITECTURE.md)**。

## 结论

**测通了。不一定必须是 Bun 本体，但 TLS ClientHello 必须是 Bun 那一套 cipher list。**

- Bun `fetch` 直接过（200）
- **Node + `wreq-js` 自定义 `emulation.tlsOptions.cipherList`（9router 的做法）也过（200）**
- Python / curl_cffi Chrome / wreq-js 默认 Chrome profile 全挂（429）

- Python `aiohttp`、Python `curl_cffi`（Chrome / Chrome124 指纹）、Node + `wreq-js`（chrome_149 / chrome_131）→ 全部 `429 FreeUsageLimitError`
- **Bun `fetch` → `200`**，拿到真实 SSE 流和文本
- 关键不只是请求头，还要求**逐字一致的官方 CLI system prompt**

`429 FreeUsageLimitError` 是误导性报错：本机官方 `opencode run` 同一出口 IP 一直 200，所以 429 实际是网关指纹拒绝，不是额度耗尽。

## 实测矩阵

| 测试 | 结果 |
|---|---|
| 官方 `opencode run -m opencode/big-pickle` 直连 | 200，输出 `OK` |
| 自签 CA MITM 抓官方客户端真实请求 | 抓到路径 `/inference/openai/v1/chat/completions`；UA `opencode/1.19.5 ai-sdk/provider-utils/4.0.23 runtime/bun/1.4.4`；头 `authorization: Bearer public`、`x-opencode-client: cli`、`x-opencode-project: global`、`x-opencode-request: msg_...`、`x-opencode-session` + `x-opencode-session-id`；body 带完整 CLI system prompt、`stream:true` |
| 抓到的请求原样用 Python aiohttp 重放 | 429 |
| 抓到的请求原样用 curl_cffi（Chrome 指纹）重放 | 429 |
| 抓到的请求原样用 Bun fetch 重放 | **200** |
| Bun + Node `wreq-js`（chrome_149 / chrome_131） | 429 |
| Bun + 手写最小头 + 手写 tools（bash/read） | 429 |
| Bun + 抓到的 body，只把 system prompt 换成 "You are a helpful assistant." | 429 |
| Bun + 抓到的 body，只改 user 内容 | **200** |
| Bun + 抓到的 body，最小化到 5 个头 | **200** |
| Bun + 新铸造的 session id（倒序时间戳 + 14 base62） | **200** |
| Bun + UA 改成 curl/8、删掉 UA、旧 `opencode/1.18.32` | 429（UA 是必要项） |
| Bun + UA 改成 v2 `opencode/latest/2.2.3/cli` | **200** |
| Python/curl_cffi/wreq-js + **v2 UA** + 官方 body | 仍 429（UA 不能替代 TLS 栈） |
| wreq-js chrome_149（os=windows）+ v2 UA | 429 |
| **wreq-js + 自定义 Bun cipher list + v2 UA** | **200** |
| **Python curl_cffi 0.9/0.17 + `SSL_CIPHER_LIST` 设为 Bun list** | **200** |

## 可复用客户端

`zen_bun_client.js`：读 `wire_meta.json` 里的官方 system prompt 模板，铸造新 session，替换 user 消息后用 Bun fetch 直连。

```bash
bun zen_bun_client.js "用一句话说明你是通过什么传输栈调通的"
# HTTP 200 session ses_xxx
# ANSWER: 传输栈调通方式说明
```

注意：抓到的模板是 **title-generator 提示词**（Opencode 发标题请求时用的），所以模型会按“生成 ≤50 字标题”来回答，而不是正常问答。要拿正常回答，需要用 MITM 抓官方客户端的主请求体（或直接从 `sst/opencode` 源码生成完整 system prompt）替换模板。

## bridge.py（可扩展反代桥，已本地烟测 200）

`bridge.py` + `config.json`：stdlib `ThreadingHTTPServer` + curl_cffi，单进程，提供
`GET /health`、`GET /v1/models`、`POST /v1/chat/completions`。

- `kind: "zen"` → 走 Bun cipher list + 抓包 system prompt + 稳定 session
- `kind: "openai"` → 普通 OpenAI 兼容上游，只需 `base_url` / `api_key` / `models`
- 模型路由：`provider/model`（如 `zen/big-pickle`）；默认 provider 可直接用裸模型名
- 新增端点只改 `config.json`，不改代码

本地烟测：`curl .../v1/chat/completions -d '{"model":"zen/big-pickle",...}'` → 200 + SSE。

部署：`python3 -m venv .venv && .venv/bin/pip install curl_cffi==0.9.0`；
后台：`setsid nohup .venv/bin/python bridge.py > bridge.log 2>&1 < /dev/null & disown`。

## 9router 的做法（`decolua/9router`）

- `open-sse/services/opencodeTlsClient.js`：关键不是选 Chrome profile，而是显式传入 Bun 的 17 个 cipher 组成的 `OPENCODE_CIPHER_LIST`，注释里写明上游只比 JA4 的 cipher hash（Bun: `5b57614c22b0`），同列表换顺序也能过；session 按 proxy URL 缓存复用。
- `open-sse/executors/opencode.js`：UA `opencode/latest/2.0.26/cli`，头 `x-opencode-session` / `x-opencode-session-id` / `x-session-affinity` / `x-session-id` 同值，`x-opencode-project: global`；**v2 不能带 `x-opencode-request`**；session 按会话稳定，429 后丢弃重铸；`overloaded` 429 才重试。
- `open-sse/utils/opencodeFingerprint.js`：body 必须有官方 `read` + `shell` 逐字定义（description + parameters），system prompt 必须含 `<env>` 标记；工具名含 `terminal` 会被网关 429，要别名化。

本机验证：`wreq_buncipher.mjs` 用 wreq-js + 这份 cipher list + v2 UA + 抓到的官方 body → **200**。

**更轻的方案（已验证）**：`curl_custom.py` 用 Python `curl_cffi` 的低层 `Curl`：先 `impersonate('chrome')`，再用 `setopt(CurlOpt.SSL_CIPHER_LIST, <Bun 17 cipher 列表>)` 覆盖 cipher list → **200**（0.9.0 和 0.17.0 都通过）。arm64 wheel 只有 ~7MB，手机上 `pip install curl_cffi` 即可，不需要 Bun / Node / 额外二进制。

## 并发实测

`bench.py`（每线程一个独立 Curl，覆盖 cipher list，短 prompt）：

- 并发 5：5/5 全部 200，wall 5.95s，单请求 3.5–5.9s
- 并发 10：10/10 全部 200，wall 7.93s，单请求 4.2–7.9s

GIL 在 `curl.perform()` 期间释放，所以 Python 多线程能真并发；libcurl 的 TLS 握手和 HTTP/2 多路复用是瓶颈，不是 Python。注意：额度按出口 IP + session 计，并发只提高吞吐、不提高总额度；上游还有 `overloaded` 型 429，需要退避重试。

## 文件说明

- `wire_meta.json` — 抓到的真实请求头 + body 模板
- `zen_bun_client.js` — 已测通的 Bun 客户端
- `replay.py` — Python 重放（失败，429）
- `py_exact.py` — aiohttp / curl_cffi 精确重放（失败，429）
- `wreq_test.mjs` — wreq-js Chrome 指纹（失败，429）
- `ablate.js` — Bun 上的单变量对照（定位到 system prompt 是关键）
- `min_bun.js` / `bun_variants.js` / `cf.py` / `probe.py` — 其他尝试

## 下一步

1. 用 MITM 抓主对话请求（不是标题请求），把 `wire_meta.json` 的 body 换成主 prompt，得到正常的问答客户端。
2. 用 Python 做业务层，Bun 只做 HTTP 传输 sidecar（本地 loopback 桥）。
3. OpenCode 升级后 system prompt / UA / 工具定义会变，需要重新抓包刷新模板。
