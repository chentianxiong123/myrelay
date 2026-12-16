# 结构对比：Python PoC vs TS + Bun

两版并存是刻意的，不是没整理。Python 版是**证据基线**，TS 版是**生产实现**。
扔掉前者，后者就变成没有出处的断言。

---

## 一、问题是什么

`429 FreeUsageLimitError` 是**误导性报错**。名字像额度耗尽，实际是**网关指纹拒绝**。

判定依据（[`poc/README.md`](./poc/README.md) 的消融结论，结论已固化到
`src/opencode/wire.ts` 与 `docs/internal/opencode-429-指纹与UA排查.md`）：
同一出口 IP 下，官方 `opencode run` 一直 200，
而 Node / Python / curl_cffi 默认 Chrome 指纹全部 429。
→ 不是额度，是 TLS ClientHello 不匹配。

上游比的是 **JA4 的 cipher hash**，Bun 的指纹是 `5b57614c22b0`。

---

## 二、Python 版（`poc/`）—— 证据基线

消融实验的产物。37 行矩阵逐个变量钉死"到底是什么导致 429"。

| 文件 | 作用 |
|---|---|
| `bridge.py` | **可工作的反代桥**（stdlib ThreadingHTTPServer + curl_cffi） |
| `probe.py` / `replay.py` | 抓包后的重放对照 |
| `py_exact.py` | aiohttp / curl_cffi 精确重放（**失败 429**，作为反例） |
| `curl_custom.py` | **关键突破**：`impersonate('chrome')` 后 `setopt(SSL_CIPHER_LIST, BUN_CIPHERS)` |
| `ablate.js` | Bun 上的单变量对照（定位到 system prompt 是关键） |
| `min_bun.js` / `bun_variants.js` / `ua_abl.js` | 最小头 / 变体 / UA 消融 |
| `wreq_test.mjs` / `wreq_buncipher.mjs` | Node + wreq-js 的 Chrome profile（失败）与自定义 cipher（通过） |
| `zen_bun_client.js` | **Bun fetch 直连**（通过）——证明 Bun 天然指纹对 |
| `bench.py` | 并发实测：GIL 在 `curl.perform()` 期间释放，10/10 全 200 |
| `cf.py` / `min_bun.js` | Cloudflare / 其他尝试 |

**结论来源**：[`poc/README.md`](./poc/README.md)，完整排查链路见
`docs/internal/OPENCODE-429-排查记录.md`。

---

## 三、TS 版（`src/`）—— 生产实现

| 文件 | 职责 |
|---|---|
| `index.ts` | 入口，加载配置、起服务、信号处理 |
| `config.ts` | 配置加载 + 类型 |
| `server.ts` | `Bun.serve` 路由：静态页 / 协议与面板分发 / 面板登录拦截 / 兜底 404 |
| `routes/v1.ts` | 对外协议端点（OpenAI / Claude / Codex / 嵌入 / 搜索） |
| `routes/panel.ts` | 面板 API 端点（`/api/*`），运行时状态经 `PanelDeps` 注入 |
| `http.ts` | `json()` 等 HTTP 小工具 |
| `router.ts` | `provider/model` 解析 + 实例选择 + `/v1/models` |
| `gateway.ts` | 实例健康、冷却、黏性池 |
| `provider.ts` | **Provider 接口**（接新 provider 只实现这个） |
| `providers/opencodezen.ts` | OpenCode Zen 免费层实现 |
| `providers/openai.ts` | 通用 OpenAI 兼容上游 |
| `opencode/fingerprint.ts` | UA / 工具名 / headers / 响应还原（对齐 9router 的 `opencode.js`） |
| `opencode/wire.ts` | 免费层 body 构造：抓包 system prompt 当通行证 + 追加覆盖指令 |
| `opencode/cli/` | 官方 CLI 指纹复刻（request / assets / identity / types） |
| `session.ts` | session 铸造 + 5 级会话身份解析 |
| `monitor.ts` | 请求/系统日志 + 统计桶 |
| `net.ts` | fetch 封装 + 出口（代理池 / 直连）+ ECH |

> **对照说明**：本节原写的 `providers/zen.ts` / `cipher.ts` / `wire.ts` / `opencode.ts`
> 四个路径已随目录整理变更：
> - `providers/zen.ts` → `providers/opencodezen.ts`（名字对齐上游产品名）
> - `cipher.ts` → `docs/tls-cipher-list.md`（参考件，不是运行时代码）
> - `wire.ts` → `opencode/wire.ts`
> - `opencode.ts` → `opencode/fingerprint.ts`
>
> 逻辑未变，只是位置和名字变了。

---

## 四、逐项职责对照

| 职责 | Python 版 | TS 版 |
|---|---|---|
| 入口 | `bridge.py` 单文件 | `index.ts` + `server.ts` |
| HTTP 服务 | `ThreadingHTTPServer`（stdlib） | `Bun.serve` |
| **TLS 指纹** | `curl_cffi` + `setopt(SSL_CIPHER_LIST)` | **Bun 原生 `fetch`，无需任何 shim** |
| 上游请求 | `curl.Curl()` 手工回调 | `await fetch()` |
| SSE 流 | `queue.Queue` + 线程 | `ReadableStream` 直接管道 |
| session 管理 | `Sessions` 类 + `threading.Lock` | `Sessions` 类 + `Map` |
| session 铸造 | `~(ms*0x1000+1) & mask48` + 14 base62 | 同（`BigInt` 版） |
| 模型路由 | `Router.resolve` | `Router.resolve`（同逻辑） |
| 通用 provider | `OpenAIProvider` | `OpenAIProvider` |
| 配置 | `config.json` | `config.json`（同 schema） |
| 鉴权 | `token` 字段 | `token` 字段（同） |

**逻辑逐行等价**，只有运行时和 I/O 模型换了。

---

## 五、核心差异：TLS 层

这是唯一的本质区别，其余都是管道。

**Python 版**必须显式伪造：
```python
c.impersonate("chrome")                          # 先变成 Chrome
c.setopt(C.CurlOpt.SSL_CIPHER_LIST, BUN_CIPHERS) # 再把 cipher 换成 Bun 的
```

**TS 版**一行都不用：
```ts
await fetch(url, { method: "POST", headers, body })
```

因为**跑它的运行时就是 Bun**，ClientHello 天生是那个指纹。
Python 版是在"伪装成 Bun"，TS 版是"本来就是 Bun"。

---

## 六、依赖与部署对比

| | Python 版 | TS 版 |
|---|---|---|
| 运行时 | CPython 3 + venv | Bun 1.3.14 |
| 额外依赖 | `curl_cffi==0.9.0`（arm64 wheel ~7MB） | **0 个运行时依赖** |
| 仓库体积 | `.venv` 35MB（已排除） | `node_modules` 只有 typescript + 类型 |
| 装依赖时间 | 要下 wheel | `bun install` ~1s，只装 dev 依赖 |
| 启动 | `.venv/bin/python bridge.py` | `bun run src/index.ts` |
| 类型安全 | 无 | `tsc --noEmit` 全绿 |
| 接新 provider | 改 `bridge.py` 一个文件 | 实现 `Provider` 接口，加一个文件 |

---

## 六·五、黏性路由与复用（照 9router 移植）

9router 其实是**两套独立的黏性机制**，作用层面不同，别混。

### 机制 A：模型轮换（`rotation.ts` ← `combo.js`）

**全局按 combo 名计数**，跟会话无关。

```
stickyLimit = N 表示"同一模型连续服务 N 个请求，然后前进到下一个"

N=1 → 每请求都换（纯 round-robin）
N=3 → 同一模型扛 3 个请求再轮换
```

状态机（`getRotatedModels`）：

```
currentIndex = state.index % models.length
nextUseCount = state.consecutiveUseCount + 1

nextUseCount >= stickyLimit ?  index 前进一格，计数清零
                              :  index 原地不动，计数 +1
```

**已修正的一个误传**：`normalizeStickyLimit` 的函数级默认是 **1**，不是 3。
3 是 settings 层填进来的值。之前记录成"默认 3"是错的。

### 机制 B：会话身份解析（`session.ts` ← `sessionManager.js`）

**按会话**，决定"这个请求属于哪个会话"，从而决定复用哪个 session。

9router 原版 4 级 + myrelay 补 1 级：

| 级 | 来源 | 何时命中 |
|---|---|---|
| ① | 客户端自带 session | Claude Code header、Antigravity envelope、`x-session-id` 等 |
| ② | 累积 assistant 文本哈希 | `sha16(scope:connectionId:前50字)`，≥50 字符才生效 |
| ②·补 | **首条 user 消息**（myrelay 加） | 无 assistant 文本时；≥16 字符才生效 |
| ③ | `workspaceId` | 账号级兜底 |
| ④ | 按连接 | `identityKey(headers)` → 进程生命周期内稳定 |

**A 管"流量往哪分"，B 管"这个请求算谁的会话"。**
上游按 session 计额度时，B 才是真正保住额度的那一个。

### 两处不能照抄的地方

**① `translateSessionId` 确定性派生 —— 在 `/inference/v1` 上不通。**

9router 有个"identity 确定性派生出 `ses_` id，所以不需要 Map 缓存"的做法
（`opencode-zen.js:69`）。实测**连发 3 次全 429**（间隔 3s，排除限流），
真实时间戳版本 200。

原因：`SESSION_TIME_MASK` 只有 36 bit，而 `nowMs * 0x1000` 需要 ~51 bit。
截断后前缀高位形态与真 CLI 完全不同，上游解码即拒。

9router 的 zen 执行器跑的是 `/zen/v1/responses`，不是 `/inference/v1`，
所以它在 9router 那边没事。**别脱离端点抄函数。**

教训：**形状合法 ≠ 端点接受。** 22 个测试全绿时线上还在 429，
因为测试只验正则，没验端点。

**② 首条 user 消息这一级是 9router 的洞。**

9router 故意不做：怕两个会话首条都是 "hi" 撞车。但那是"宁撞车不区分"的
取舍。裸 OpenAI 兼容客户端两头都没有（不发 client session，第一条又还没
assistant 文本），全落到 per-connection —— **实测 3 个不同会话拿到同一个
`ses_`**。在按 session 计额度的免费层上等于所有会话共享一个额度。

9router 踩不到，因为它的上游（Claude Code、Codex）总会补上更高级别。

### 与 myrelay 的对应

```
rotation.ts       机制 A（模型轮换）
session.ts        机制 B（5 级身份解析）+ translateSessionId 忠实记录
providers/opencodezen.ts  StableZenSessions：身份决定 KEY，mintSession 产生 VALUE
                  identityKey：connectionId → auth 摘要 → "zen:default"
```

缓存仍必须保留：身份确定性 ≠ value 可确定性重算。
value 用 digest 派生会被端点拒，只能用真实时间戳铸造。

验证：3 个不同会话 → 3 个不同 sid（`dd83336fa`/`dd83322be`/`dd8331393`），
重复请求命中同一 sid，全部 200。

---

## 六·六、system prompt 的双重身份（已解决）

抓包拿到的 system prompt 是 OpenCode 的**标题生成器**。之前以为它是必需的、
没法换 —— 错。实测把它拆成两件事：

| 实验 | 结果 |
|---|---|
| 抓包原样 system | **200**，但输出被砍成 ≤50 字标题 |
| 去掉 system | 429 |
| 换成通用 system ("You are helpful") | 429 |
| 原样 system **整段倒序** | **200** |
| 原样 + 追加覆盖指令 | **200**，输出**完整回答** |

**门控查的是"包含哪些关键词"，不查顺序、不查全文。**

9router 不注入 system 是因为它的下游（Claude Code / Codex）本来就发；
裸 OpenAI 客户端没有，所以桥必须补。但补了会被模型当指令执行。

**解法**（`opencode/wire.ts`）：保留抓包全文当通行证，**后面追加覆盖指令**，
让模型以最后一段为最终指令。首条 user 消息也追加强化。

实测通过桥：
```
"Write a haiku about the sea."
→ Waves whisper at dawn / Salt wind carries gulls homeward / Tide erases names

"Explain in 4 sentences why the sky appears blue."
→ 完整 4 句、约 100 词的解释
```

关键教训：**别急着重新抓包**。门控检查与模型行为可以解耦 —— 通行证照留，
指令覆盖。这比 MITM 抓主对话请求简单得多。

---

## 六·七、对齐 9router 的补齐项（`opencode/fingerprint.ts`）

照 `opencode.js` + `opencodeFingerprint.js` 补齐，逐项实测：

| 项 | 补齐前 | 补齐后 | 实测 |
|---|---|---|---|
| session 头（affinity / session-id / accept） | 缺 3 个 | ✅ 全带 | 无害，200 |
| UA 治理（合法透传/否则固定） | 写死 | ✅ | 无害，200 |
| 端点分流（responses/messages/chat） | 全走 chat | ✅ | 兼容两种 base |
| reasoning_content 注入 | 无 | ✅ | kimi/deepseek |
| 工具名避让 + 响应还原 | 无 | ✅ | 单测通过 |
| read/shell 逐字工具 | 无 | 代码有，**默认关** | ⚠ 见下 |

**关键发现：read/shell tools 在我的抓包路径上会 429。**

二分实测（抓包原样头/body 做基线）：
```
① 基线（无 tools）              → 200
② 只加 read/shell tools         → 429
③ 只加 3 个额外头               → 200
④ 只换 UA→2.0.26                → 200
```

**两条路径行为相反**：
- 我的 `/inference/openai/v1`：带非空 tools → 429（连简化定义也 429，与内容无关）
- 9router `/inference/v1`：缺 tools → 403

所以 tools 代码保留（含避让/还原全套），但 `fingerprint_tools` 配置默认 false。
留 true 通道给未来切到 9router 端点时用。

**另一发现：hy4 是思考模型，内容在 `reasoning_content` 字段。**
`max_tokens=200` 时思考用掉 867 token 还没输出正文 → 看起来是空回答；
给 800 就正常出完整俳句。接 new-api 时要保证 max_tokens 足够大。

---

## 七、已知限制

1. ~~**system prompt 是标题生成器**~~ —— **已解决**（见下）。
2. **`bridge.py` / `index.ts` 都没有开机自启**，重启即失效。
   （生产侧已用 supervisor 托管 `myrelay`，见部署环境。）
3. ~~**`token` 为空** = 无鉴权，仅靠 LAN 隔离。~~ —— **已不成立**：
   现行 `config.json` 的 `token` 已有值，网关鉴权是**启用**的
   （未带 token 的 `/v1/models` 返回 401）。但 `token` 是**单一静态值**，
   不区分调用方；没有多租户、没有按 token 的配额或限流。
4. 上游 cipher list 若变更，两版都得重新抓。
5. ~~**`server.ts` 里的面板 API 段（`/api/*`）尚未拆出**~~ —— **已解决**。
   `server.ts` 现在只留：静态页分发、`handleV1` 调用、`handlePanel` 调用、
   `/health`、兜底 404。`/api/*` 全部在 `routes/panel.ts`（`handlePanel`），
   `/v1/*` 全部在 `routes/v1.ts`（`handleV1`）。
   面板运行时状态（`liveCfg` / `router` / `gatewayKeys` / `panelSessions` /
   `reloadRuntime` …）通过 **`PanelDeps` 依赖注入**传入，且 `liveCfg` /
   `router` / `gatewayKeys` 用的是 **getter 而非快照** —— 外部改
   `config.json` 触发热重载后，面板读到的必须是新配置。
   面板登录拦截（`/api/*` 统一鉴权 + 放行 `/api/login`、`/api/session`）
   仍留在 `server.ts`，因为它必须在所有面板路由之前统一生效。
6. **`Bun.serve` 的 `idleTimeout` 已放宽到 120 秒**（不是限制，是已处理的配置）——
   不配的话 Bun 默认约 20 秒就切断「无字节活动」的请求，打印
   `Bun.serve() timed out a request after 10 seconds`（文案写 10s，实测约
   20.5s 才断）。推理型上游首字节延迟或思考停顿容易超这个阈值，SSE 流式会被腰斩。
   注意这是**空闲**上限、不是请求总时长上限 —— 长流式请求不受影响。
   本地对照实测：默认配置 20.5s 被断；配 120 后 159s 仍在，
   warning 消失（被切断的是客户端自己的超时，不是服务端）。

---

## 七·五、代码现状 vs 9router

9router 是**参照物**，不是运行中的组件 —— 本仓库没有 9router 的代码，
只有「对齐它时实测出的结论」。下表标注每条结论在**当前代码**里的落点：

| 9router 的做法 | myrelay 现状 | 代码落点 |
|---|---|---|
| `combo.js` 按 combo 名全局计数轮换 | 已移植，函数级默认 `stickyLimit = 1`（不是 3） | `src/rotation.ts` |
| `sessionManager.js` 4 级身份解析 | 补到 5 级（加「首条 user 消息哈希 ≥16」一级） | `src/session.ts` |
| `identity` 确定性派生 `ses_` id | **不能照抄** —— 36bit 掩码在 `/inference/v1` 上必 429 | `src/session.ts` 的 `translateSessionId` |
| `opencode.js` + `opencodeFingerprint.js` | 已移植，read/shell 工具**默认关**（抓包路径带 tools 会 429） | `src/opencode/fingerprint.ts` |
| 上游 `/zen/v1/responses` | myrelay 走 `/inference/v1`（会话身份不同，不能混用端点结论） | `src/opencode/wire.ts` |
| 不注入 system prompt | myrelay 必须注入（裸 OpenAI 客户端不发），但用「全文当通行证 + 追加覆盖」解耦 | `src/opencode/wire.ts` |
| 无 model fingerprint 工具 | 有全套避让/还原，但配置默认 `fingerprint_tools: false` | `src/opencode/fingerprint.ts` |

> **教训**：形状合法 ≠ 端点接受。9router 的 session 派生在它的端点上通，
> 搬到 `/inference/v1` 就不通 —— 别脱离端点抄函数。

---

## 八、为什么 Python 版值得留下

TS 版能跑，**是因为有人先证明了那条路能通**。
[`poc/`](./poc/) 的消融脚本是这份结论的推导过程：
UA 能不能替代 TLS 栈？system prompt 是否必要？
cipher list 换顺序还能不能过？——都是靠它钉死的。

TS 版是结论，`poc/` 是推导过程。两者都在，仓库才站得住。
（排查全程见 `docs/internal/OPENCODE-429-排查记录.md`。）