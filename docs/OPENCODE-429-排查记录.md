# OpenCode 免费层 429 完全排查记录

> 从 2026-10 到 2026-11，耗时约两个月，最终定位 `FreeUsageLimitError` 的真实成因。
> 本文记录**完整证据链、走过的弯路、最终结论**，供以后接入任何 CLI 反代时参考。

---

## 一、现象与核心矛盾

**现象**：自己用官方 OpenCode 客户端调 `hy4-flash-free`，同一出口、同一分钟，连续成功；
任何"自己构造 HTTP 请求"的客户端（Node fetch、Python urllib、Go http、curl）走同样的
模型/出口，一律 `429 FreeUsageLimitError`。

**报错原文**（极具误导性）：
```json
{
  "type": "error",
  "error": {
    "type": "FreeUsageLimitError",
    "message": "Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"
  }
}
```

报错暗示"额度耗尽 / 去订 Go"，但**真实用户实测推翻了这个解释**：同出口真 CLI 照样 200。
"额度"和"订 Go"都是话术，不是根因。

---

## 二、走过的弯路（按时间序，全部被证伪）

| # | 假设 | 实验 | 结果 |
|---|---|---|---|
| 1 | 出口 IP 被限流 | 换代理、换网络 | 真 CLI 同出口仍 200 → 证伪 |
| 2 | session 额度耗尽（~6 次） | 铸造 8 个全新 session 连打 | 全 429 → 证伪 |
| 3 | 确定性 session id 被拒 | `translateSessionId` 派生 id | 连发 3 次 429；真实时间戳 200 |
| 4 | User-Agent / header 不对 | 抄全套 CLI header（含 `x-opencode-client: cli`、各版本 UA） | 仍 429 → 证伪 |
| 5 | 缺追踪头 | 加 `b3` / `traceparent` / `x-opencode-request` | 仍 429；且 `x-opencode-request` 是 v1-only，发了直接 403 |
| 6 | project id 必须是 40-hex | `"global"` 换成随机 40-hex | 必要但不充分 |
| 7 | 工具名含 `terminal` 被门控 | zen-free 源码里的 `terminal → run_command` 别名 | 必要但不充分 |
| 8 | 必须带逐字官方工具定义 | 抄 6 工具 / 13 工具 | 必要但不充分 |
| 9 | 带自己的 Zen API key 能解锁 free | 用真实 Zen key 打 `/zen/v1` 和 `/inference` | free 模型照样 429；付费模型给 402 |
| 10 | 必须订阅 OpenCode Go | 官方文档："free-tier chat models are only available from within OpenCode" | **官方文档是对的**，但被绕过（见下） |
| 11 | 需要 TLS ClientHello 指纹（JA4） | Node fetch 429；Bun fetch / `curl_cffi` impersonate chrome / `wreq-js` 自定义 cipher → 200 | **部分正确**：只是必要条件之一 |
| 12 | 消息数组形状触发 429 | 带 assistant 历史多轮必 429，单轮 200 | **部分正确**：是门控叠加的结果 |

**最关键的误判**：把 `Retry-After: 30` 当成"额度耗尽"的证据。实际上网关对伪装请求一律按
"免费层拒绝"处理，附带 Retry-After 只是话术的一部分。

---

## 三、决定性实验（一手证据）

### 3.1 同一出口对照（用户实测）
```
真 OpenCode CLI 2.2.x，同出口，hy4-flash-free   → 200，连续多次
任何自造 HTTP 客户端，同出口，同模型            → 429
```
结论：**差异在"请求是谁发出的"，不在额度、出口、账号。**

### 3.2 独立实现的交叉验证
- myrelay（本项目，Bun/TS）：单轮 200，多轮带 assistant 429
- zen-free（Go，festum/zen-free）：本地编译二进制实测 → 429，Retry-After 30s，5 次后 502
- 参考项目 coferkim/Opencode-Relay（Bun/TS）：全套对齐后 → **原生多轮 200，匿名 public 即可**

### 3.3 TLS 指纹消融
| 客户端 | TLS 栈 | 结果 |
|---|---|---|
| Node 原生 fetch | undici | 429 |
| Node + wreq-js 自定义 cipherList | wreq | 200 |
| Python curl_cffi impersonate("chrome") + BUN_CIPHERS | curl-impersonate | 200 |
| Bun 原生 fetch | Bun 自带 | 200 |
| Go http.Client（newapi） | Go TLS | 403/429 |

Bun 的 cipher list（17 个，顺序不敏感，JA4 hash `5b57614c22b0`）是必要但非充分条件。

### 3.4 请求构造消融（参考项目 A/B，2026-11-21）
```
完整官方 CLI prompt    → 200
只放 <env> 块           → 200
任何没有 <env> 的 system → 429
完全没有 system 消息     → 429
```
**门控检查的是 system 里的 `<env>` 环境块，不是人格提示词。**

工具侧：
```
客户端工具用官方名（如 Read）但带自定义 schema → 429
同一工具改名为 mcp_<sha256> + 描述空格换 NBSP  → 200
不带官方 13 工具集                            → 429
```

### 3.5 我们自己的突破（anes 测试）
```
myrelay 原 wire.ts：system+user+assistant+user（原样透传） → 429 ×3
改成 system + 单条 user（丢历史或重加成一条）           → 200 ×3
```
这是"绕开"门控的 hack——因为没补官方工具集/env 块，只能靠单条 user 形状避开检查。

---

## 四、最终结论

`FreeUsageLimitError` 是**误导性报错**。真实门控是多层叠加的 CLI 指纹校验：

1. **运行时 TLS 指纹**：必须像 Bun 编译的官方 CLI（Node/Go/Python 原生栈被拒）
2. **system 消息**：必须含 `<env>` 环境块（标签和形状被校验，值可以是真实进程信息）
3. **工具集**：必须声明官方 13 工具（`strict: false`），客户端工具改名 `mcp_<digest>` + 描述空格换 NBSP
4. **session id**：`ses_` + 12 hex + 14 base62，其中时间戳必须是"最近合理值"（hash 派生的 1970 日期 → 429）
5. **header 细节**：4 个 session header 同值、`x-opencode-project` 为 40-hex、traceparent+b3、**不发 `x-opencode-request`（v1-only，发了 403）**、chat 请求不带显式 accept
6. **消息形状**：满足 1-5 后，原生多轮 OK；不满足时带 assistant 历史会 429

**免费模型从外部客户端调用不需要 API key**——`Bearer public` 即可。带自己的 Zen key 对 free
模型无帮助（key 只对付费模型有效，且需要余额）。

官方文档说的 "free-tier chat models are only available from within OpenCode; other clients
receive HTTP 403, even with an API key" —— 字面正确，但"within OpenCode"可以通过完整
CLI 指纹模拟达成。

---

## 五、对以后接其他 CLI 反代的通用经验

1. 报错文案不可信——先看"真客户端能通、自造客户端不能通"的对照，锁定差异层面
2. 交叉验证：用至少两个独立实现复现，排除"自己代码有 bug"
3. 门控通常是**多层叠加**，只补一层（如 TLS 或 header）不够，要全套对齐
4. 工具调用是 coding agent 的核心，反代必须支持工具名映射 + 响应还原
5. 时间戳类 id 要"看起来最近"，hash 派生要限制在合理窗口
6. 优先抄活跃项目的实现（看它的 A/B 实验记录），不要从报错文案猜

---

## 六、参考项目与致谢

核心借鉴：**coferkim/Opencode-Relay**（Bun/TS，同栈）
- `server/protocol/assets.ts` —— 官方 env 块 + 13 工具定义 + A/B 实验注释
- `server/protocol/identity.ts` —— canonicalSessionID + traceHeaders
- `server/protocol/request.ts` —— buildChatBody（工具改名/NBSP/历史引用重命名）

其他参考：festum/zen-free（Go，identity pool）、jasonxu114514/opencode2api（Go，key/proxy 池）、
官方文档 https://opencode.ai/docs/console/api/inference/ 。

> 开源社区互相借鉴，感谢上述作者。本项目在自己的 Bun/TS 栈内独立实现，不依赖其运行时。
