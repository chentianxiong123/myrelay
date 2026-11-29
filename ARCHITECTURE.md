# 结构对比：Python PoC vs TS + Bun

两版并存是刻意的，不是没整理。Python 版是**证据基线**，TS 版是**生产实现**。
扔掉前者，后者就变成没有出处的断言。

---

## 一、问题是什么

`429 FreeUsageLimitError` 是**误导性报错**。名字像额度耗尽，实际是**网关指纹拒绝**。

判定依据（`poc/README.md`）：同一出口 IP 下，官方 `opencode run` 一直 200，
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

**结论来源**：`poc/README.md` 的消融矩阵。

---

## 三、TS 版（`src/`）—— 生产实现

| 文件 | 职责 |
|---|---|
| `index.ts` | 入口，加载配置、起服务、信号处理 |
| `config.ts` | 配置加载 + 类型 |
| `server.ts` | `Bun.serve` 路由，SSE 原样透传 |
| `router.ts` | `provider/model` 解析 + `/v1/models` |
| `provider.ts` | **Provider 接口**（接新 provider 只实现这个） |
| `providers/zen.ts` | OpenCode 免费层实现 |
| `providers/openai.ts` | 通用 OpenAI 兼容上游 |
| `session.ts` | session 铸造 + 按会话稳定复用 |
| `cipher.ts` | Bun 17 cipher（对照 / Node 回退用） |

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
4 级优先级（`resolveSessionIdentity`）：

| 级 | 来源 | 何时命中 |
|---|---|---|
| ① | 客户端自带 session | Claude Code header、Antigravity envelope、`x-session-id` 等 |
| ② | 累积 assistant 文本哈希 | `sha16(scope:connectionId:前50字)`，**首条 user prompt 相同但 assistant 不同就不撞车** |
| ③ | `workspaceId` | 账号级兜底 |
| ④ | 按连接 | `connectionId` → 进程生命周期内稳定 |

**A 管"流量往哪分"，B 管"这个请求算谁的会话"。**
上游按 session 计额度时，B 才是真正保住额度的那一个。

### 与 zen-bridge 的对应

```
rotation.ts      机制 A（模型轮换）
session.ts       机制 B（身份解析 + 铸造）
providers/zen.ts StableZenSessions：身份决定 key，mintSession 产生 value
```

验证：同会话连发 3 次 → 日志三次 `sess=connection`，全部 200。

---

## 七、已知限制

1. **system prompt 是标题生成器**（`wire_meta.json` 抓的是标题请求）。
   模型会把输入当"生成 ≤50 字标题"处理，不是正常问答。
   → 修法：MITM 抓官方客户端的**主对话**请求换模板。
2. **`bridge.py` / `index.ts` 都没有开机自启**，重启即失效。
3. **`token` 为空** = 无鉴权，仅靠 LAN 隔离。
4. 上游 cipher list 若变更，两版都得重新抓。

---

## 八、为什么 Python 版值得留下

TS 版能跑，**是因为有人先证明了那条路能通**。
`poc/` 的 37 行矩阵是这份结论的唯一出处：
UA 能不能替代 TLS 栈？system prompt 是否必要？
cipher list 换顺序还能不能过？——都是靠它钉死的。

TS 版是结论，`poc/` 是推导过程。两者都在，仓库才站得住。