# 搜索供应商接入与公共 SearXNG 实例实测记录

> 记录时间：2026-12-05 ｜ 对应提交：`3e192f5`（8 家）、`bf78b9b`（Firecrawl/Diffbot）
> 结论先行：聚合端口 `/v1/search` 共 10 家供应商全部源码接入；公共 SearXNG 实例实测全军覆没（32/32 不可用），SearXNG 的可用路径只有自建。

---

## 1. 架构（学 9router：provider 即选供应商）

单一聚合端口，不按供应商开端口：

```
POST /v1/search
{ "provider": "duckduckgo", "query": "...", "max_results": 5 }
```

- **provider = 供应商 id**（也是面板模板名、实例的 `template` 字段）
- 每家一个 `SearchProvider` 实现（`src/search/providers/<id>.ts`）：自己的请求构造 + 自己的 **normalizer**，统一归一化成 `SearchResult`（对齐 9router makeResult 字段集）：`title / url / display_url / snippet / position / published_at / favicon_url / score / source_type / image_url`
- 多实例复用聊天那套网关：`router.gateway.select()` 加权选取 → 失败 `fail()` 进冷却 → 成功 `ok()`；最多换 3 个实例
- 出口全部走 `netFetch`（命名代理池 / ipv4 / ipv6 / strictProxy），与聊天供应商一致，不泄 IP
- MCP 的 `search` 工具加 `provider` 参数，与 `/v1/search` 共用同一 `runSearch` 管线

关键文件：

| 文件 | 职责 |
|---|---|
| `src/search/types.ts` | SearchProvider / SearchResult / SearchCtx 统一数据模型 |
| `src/search/make.ts` | makeResult（归一化）、实体解码、displayUrl、google 跳转解包 |
| `src/search/index.ts` | SEARCH_PROVIDERS 注册表（10 家） |
| `src/search/providers/*.ts` | 每家供应商 |
| `src/server.ts` | `/v1/search` 路由、runSearch、`/api/config` 合成模板注入、instance/add\|update 字段支持 |

---

## 2. 10 家供应商登记表

| provider | 免 key | 免费额度（2026-12 核对） | 端点 | 实测 |
|---|---|---|---|---|
| `duckduckgo` | ✅ | 无限（匿名 HTML 两步 cookie） | html.duckduckgo.com/html/ | ✅ 经香港池出结果 |
| `bing` | ✅ | 无限（HTML 解析） | cn.bing.com/search（无代理）/ www.bing.com（走代理） | ✅ 出结果（CN 索引相关性一般） |
| `firecrawl` | ✅ | 每 IP 每日限额（0 点 UTC 重置），有 fc- key 限额更高 | api.firecrawl.dev/v2/search | ✅ keyless 实测出结果 |
| `searxng` | ✅ | 公共实例全灭；自建无限 | 自填实例 `instances` | ⚠️ 见 §4，等用户自建实例 |
| `serper` | 🔑 | 注册送 2500 次（一次性） | google.serper.dev/search | ✅ 假 key 403 冒泡（路由/头/分支对） |
| `brave-search` | 🔑 | $5/月但**要绑卡** | api.search.brave.com/res/v1/web/search | ✅ 假 key 422 冒泡 |
| `tavily` | 🔑 | 1000 credits/月，免卡 | api.tavily.com/search | ✅ 假 key 401 冒泡 |
| `exa` | 🔑 | $10/月 + 注册送 $10，免卡 | api.exa.ai/search | ✅ 假 key 401 冒泡 |
| `google-pse` | 🔑 | 100 次/天；**已停止新注册，2027-01-01 关停** | googleapis.com/customsearch/v1 | ✅ 假 key 400 冒泡 |
| `diffbot` | 🔑 | 10,000 credits/月、60 QPM、免绑卡，独立爬取索引 | llm.diffbot.com/api/v1/web_search | ✅ 假 key 401 冒泡 |

特殊字段（在实例上填，不在供应商页别的模板出现）：

- `google-pse` 实例：`cx`（搜索引擎 ID，必填）
- `searxng` 实例：`instances`（逗号分隔，覆盖默认清单）
- `firecrawl` 实例：有 `fc-` key 时填 apiKey 提升限额；留空即 keyless
- `serper` 请求体可加 `"search_type": "news"` 走 /news

---

## 3. 面板接入方式

后端在 `/api/config` 的 templates 数组里**注入合成模板**（`type: "search"`，不进 config.templates、不占模型路由），前端零改动：供应商页直接多出 10 张模板卡，点进去是原生那套（实例增删改、启停 Toggle、ProxyField 代理池/IP 族、key 字段、健康统计、冷却）。

- Settings 页「接口地址」：`POST /v1/search` 说明已更新为聚合端口文案
- 独立 MCP 页已删（MCP 能力 = `/api/mcp` 端点 + search 工具 provider 参数）

---

## 4. 公共 SearXNG 实例实测全记录（2026-12-05）

**结论：32 个实例无一生还。** 失败模式四类：

### 第一轮（searx.space 高在线率实例 + 用户提到的 priv.au）

| 实例 | 失败模式 |
|---|---|
| searx.be / search.inetol.net | JS / Anubis PoW 挑战页 |
| paulgo.io / priv.au / searx.tiekoetter.com / search.rhscz.eu | 429 限流 |
| searxng.site / bus-hit.me / olumba.tech / searxng.world | 连接失败 |
| searxng.shreven.org | Anubis PoW |
| searxng.eshnetwork.space / gdebest.net / searx.ro / searxng.tr / jaydenha.uk | 429 |
| searxng.paralaxitaentomology.org / privacyredirect.com | 403（JSON 被禁） |
| searx.thefloatinglab.world | Cloudflare Turnstile |
| isci.si | 301（追不到可用目标） |
| searx.linxx.net | "browser verification required" |

### 第二轮（全量 77 个在线实例里挑未测的 15 个）

| 实例 | 失败模式 |
|---|---|
| xka.cz / gruble.de / sx.xo.st / shrt.win / bassblitzed / rhscz / party / namejeff / zina / utilibre / unredacted | 429 |
| searxng.deggo.fyi / searx.sev.monster | 418（机器人检查） |
| searx.oloke.xyz | 503 |
| sx.catgirl.cloud | 200 但 decoy 垃圾页（标题胡言乱语） |

**根因**：searx.space 自己 About 页写明的——公共实例流量大，被 Google/Bing/Startpage 等上游封得厉害，管理员普遍默认关 `format=json`（要在 settings.yml 的 `search.formats` 手动开）、上 limiter、上反爬。SearXNG 官方立场：「要用就自己装」。

---

## 5. 无限来源：searx.space 实例注册表（重点）

**这不是一份死清单，是一个自更新的机器可读注册表。**

- **`https://searx.space/data/instances.json`** 直接可拉（HEAD 请求可验证，24h 刷新，响应时间 3h 一更）
- 实例管理员通过 **[searxng/searx-instances](https://github.com/searxng/searx-instances)** 仓库 PR **自助登记**——新实例持续出现，清单自己会长大
- 每条含：在线状态、TLS 等级（A+/A/B/C/D）、月在线率、版本、IPv6、响应时间、各引擎错误率

### 已落地：注册表自动拉取（`src/search/providers/searxng.ts`）

```
优先级：用户实例（实例 extra.instances）> searx.space 注册表 > 兜底 DEFAULT_INSTANCES
过滤：network_type=normal 且 HTTP 200 且 月在线率 ≥95% 且 TLS 等级 ∈ {A+,A,B}
排序：等级分 × 100 + 月在线率 → 取前 40 → Fisher-Yates 打散 → 轮换
缓存：6h（进程内）；每个实例先试 JSON，失败自动降级 HTML，挑战页检测跳过
```

- **实测验证**：一次真实搜索的错误信息里出现 `search.liuzj.net`——不在兜底清单中，只能来自注册表 → 自动拉取链路工作正常
- 换言之：即使今天 32/32 全灭，**明天注册表上新实例，我们的池子自动跟进**，无需改代码、无需手动维护清单
- 公共实例 quota 打光时，这条路提供理论上的无限候选；实测敌人是 429/反爬（见 §4），所以定位是"自动补充"而非"主力"

### 反代 + 注册表的组合策略（未实施，记录在案）

1. 注册表拉取 → 按 §6 的 DoH+直连方法筛选"IP 层通"的实例
2. 7 个已验证网络层通的（priv.au/xka.cz/sx.xo.st/shrt.win/searxng.website/jaydenha.uk/oloke.xyz）做慢速轮换池
3. myrelay 当前端反代：客户端只记 myrelay 一个地址，7 实例轮换分摊 429 压力
4. 结论：**可行但价值有限**（429 按请求方 IP 限，只是延缓），真正值得反代的是自建实例

---

## 6. IP 层直连测试（大陆无代理 → 真实 IP）

方法：经香港池用 DoH（dns.google/resolve）拿真实 IP（绕开大陆 DNS 污染——直接解析 `www.gruble.de` 会得到 `face:b00c` 这种 Facebook 投毒 IP），再 `curl --resolve H:443:真实IP` 直连测 TCP+TLS。

### ✅ 网络层全通（TCP + TLS 正常，只撞 429）——共 7 个，含 priv.au

| 实例 | 真实 IP | TCP | TLS |
|---|---|---|---|
| priv.au | 23.140.20.10 | 0.16s | 0.37s |
| xka.cz | 95.217.34.14 | 0.25s | 0.52s |
| sx.xo.st | 84.75.255.104 | 0.21s | 0.49s |
| shrt.win | 91.223.119.22 | 0.24s | 0.57s |
| searxng.website | 82.165.150.90 | 0.21s | 0.46s |
| searxng.jaydenha.uk | 149.28.133.101 | 0.28s | 0.63s |
| searx.oloke.xyz | 151.245.112.124 | 0.21s | 0.47s |

### ⚠️ TCP 通但 TLS 被掐（SNI 重置）

gruble.de / catgirl.cloud / shreven / gdebest / deggo.fyi / tsmdt.de / tiekoetter / sev.monster / rhscz / redgarden / party / namejeff / mxchange、paralaxita（TLS 完但 HTTP 不通）

### ❌ TCP 都不通

searxng.eshnetwork.space（173.66.2.41）、searxng.bassblitzed.net（104.4.9.216）

**反代评估**：上面 7 个「反代 + 慢速轮换」理论上能榨出一点用量，但 429 按请求方 IP 限，价值低、维护成本高——不推荐。真正值得的反代对象是**自建实例**（统一入口 + 鉴权 + 走我们的出口池）。

---

## 7. 决策记录

1. **聚合而非每供应商一端口**：`provider` 参数 + normalizer 统一格式，纯照 9router 的数据模型；客户端面对一种响应格式。
2. **搜索供应商回供应商页，不新开页面**：合成模板注入，出口（代理池/IP 族/key）全用原生字段；MCP 不配单独页面。
3. **SearXNG 定位为补充源而非主力**：它的结构性问题——相关性被商业引擎甩开、只回 snippet、上游封实例、JSON 默认关、limiter 随时变。主力是 DDG/Bing/Firecrawl（免 key 实测可用）+ Diffbot/Exa/Tavily（免费额度、质量高）。
4. **自建 SearXNG 路径**（待用户确认）：docker + searxng-docker 官方 compose，settings.yml 开 `search.formats: [html, json]`、limiter 放开；实例 `instances` 填 `http://127.0.0.1:PORT`。机器当前未装 docker。
5. **用户自建实例接线步骤**：确认 settings.yml 开了 JSON → 面板 SearXNG 模板加实例，`instances` 填实例地址 → `provider=searxng` 即达（直连、无额度、无限流）。

---

## 8. 数据来源

| 来源 | 内容 |
|---|---|
| [searx.space](https://searx.space/) + `data/instances.json` | **无限来源**：唯一权威公共实例注册表，PR 自助登记、24h 刷新，机器可读；本项目已落地自动拉取（见 §5） |
| [searxng/searx-instances](https://github.com/searxng/searx-instances) | 上述清单的后台仓库，PR 增删实例 |
| [searxng/searxng](https://github.com/searxng/searxng) 文档 | settings.yml 的 `search.formats` / limiter / 安装 |
| [farside.link](http://farside.link/) | 曾是随机实例跳转服务，**已关停存档**（最后静态列表含 searx.dresden.network 等），归档于 Internet Archive |
| [Firecrawl docs](https://docs.firecrawl.dev/authentication) | keyless 端点清单（v2/search、scrape、parse）、限额规则 |
| [Diffbot docs](https://www.diffbot.com/docs/web-search/post) | web_search 端点、DQL 操作符、免费 token 规则 |
| 9router-master 参考实现 | `/v1/search` 单端口 + normalizers.js + 统一 SearchResult 字段集（本项目数据模型来源） |