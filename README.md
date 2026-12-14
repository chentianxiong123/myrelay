# myrelay

**自托管 OpenAI 兼容中转：把几十家 AI 的免费额度聚合成一个端点。**

运行在 Bun 上，**源码级对接**上游协议，给任意 OpenAI 兼容客户端（Claude Code、Cursor、自定义脚本……）
一个统一的 `POST /v1/chat/completions` + `GET /v1/models`。以免费额度为主，付费仅作补充。

## 它解决什么

- **免费额度散落在几十家** → 一个端点全收，客户端零改造。
- **各家协议 / 风控 / 指纹不同** → 在源码里逐一实现，而不是套现成网关模板。
- **单出口易被风控、封 IP** → 命名代理池 + 多出口 + 多实例，按需切换。

## 核心优势

| 优势 | 说明 |
|---|---|
| **源码级对接** | 每个上游在 `src/providers/<x>.ts` 原生实现协议。OpenAI 兼容上游走通用 `openai.ts`；Trae / Cursor / Codex / CodeBuddy / DuMate / Qoder / Cloudflare / OpenCodeZen 等各有专属实现。 |
| **聚合免费额度** | 45 个模板、40+ 家免费验证过的上游，统一成 1 个 OpenAI 兼容入口。 |
| **TLS 指纹天然正确** | 跑在 Bun 上，`fetch` 的 ClientHello 指纹就是上游认的 JA4 cipher hash，零 shim。免费层 429 的真相是指纹拒绝、不是额度耗尽（见 `poc/` 消融矩阵）。 |
| **统一 API** | `/v1/chat/completions`（SSE 原样透传）+ `/v1/models`。 |
| **模型路由 + 黏性轮换** | `provider/model` 解析；`sticky`（默认）同一会话固定实例避免身份漂移，`round-robin` 分散出口；实例失败自动冷却、到期恢复、黏性坏实例自动解绑。 |
| **命名代理池** | 一个池 = 一个出口：代理服务器（http/socks5）或「**本机**」（直连）。跨实例复用；删除前检查是否仍被引用；严格代理模式绝回退直连。 |
| **多出口 / IP 版本** | 每个实例可选出口；本机自身也抽象成一个出口（`本机`）。 |
| **面板** | Web UI：概览 / 供应商 / 代理池 / 日志 / 设置。可配面板登录；密钥只存本机 `config.json`，不进仓库。 |
| **升级检测开关** | 只**检测** GitHub 新 commit（`autoCheckUpgrade`），**绝不自动升级**。 |
| **请求日志** | `logs/requests.log` 轮转（5MB 保留 `.1`），错误落 `logs/errors.log`；面板可视。 |
| **零运行时依赖** | 只用 Bun（自带 fetch/TLS）；`bun install` 仅装 dev 依赖（TS 类型），秒级。 |

## 快速开始

```bash
git clone git@github.com:chentianxiong123/myrelay.git
cd myrelay
bun install                          # 只装 dev 依赖，秒级
cp config.example.json config.json   # config.json 之后被 gitignore，绝不进仓库
bun run src/index.ts                 # 默认 0.0.0.0:8787
```

打开 `http://<主机>:8787/panel`：面板里「重置配置」→ 填各供应商密钥、启用实例、建代理池。

## 使用

```bash
# 模型列表
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8787/v1/models

# 对话（SSE）
curl -N -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"model":"<provider>/<model>","stream":true,"messages":[{"role":"user","content":"hi"}]}' \
  http://127.0.0.1:8787/v1/chat/completions
```

- **模型名**：`<供应商>/<模型>`（如 `trae/claude-3-5-sonnet`、`gemini/gemini-2.5-flash`）；默认供应商可直接用裸模型名。
- **鉴权**：网关 `token` 管 `/v1/*`；面板登录（`panelLogin`+`panelPassword`）是另一层，管 `/api/*`。
- `GET /health` 免鉴权。

## 配置（`config.json`）

顶层：`bind`、`port`、`token`、`default`、`strategy`（`sticky`\|`round-robin`）、`cooldownMs`、`quotaCooldownMs`、`cooldownStrategy`、`cooldownMaxMs`、`cooldownRules`、`stats`、`panelLogin`、`panelPassword`、`autoCheckUpgrade`、`proxyPools`、`templates`、`instances`。

- `templates.<name>`：一种供应商的转发逻辑——`type`（协议实现）、`upstream`、`models`……
- `instances[]`：模板的一次具体实现——`template`、`enabled`、`apiKeys[]`、`proxies[]`、`proxyPool?`、`proxy?`、`ipFamily?`（auto\|ipv4\|ipv6）、`strictProxy?`、`banned?`（被规则链永久隔离）。
- `proxyPools.<name>`：`{ proxyUrl（代理连接串 或「本机」）, type（http\|socks5）, isActive, strictProxy, noProxy }`。

### 冷却机制

实例失败后进入冷却，期间不参与路由；冷却到期自动恢复，黏性会话自动迁移到别的实例。

**默认退避**（没有规则命中时）：
- 冷却基数：普通错误 `cooldownMs`（默认 30s）；配额类错误（429/402/403）`quotaCooldownMs`（默认 5min）
- 退避策略 `cooldownStrategy`：`fixed`（固定基数）\| `linear`（基数 ×(1+失败数)，默认）\| `exponential`（基数 ×2^失败数，封顶 `cooldownMaxMs` 默认 30min）
- 模板可用 `cooldownMs` / `quotaCooldownMs` / `cooldownStrategy` 覆盖全局

**规则链 `cooldownRules`**：按数组顺序匹配，**首个命中即用**；一条规则内的条件是「与」关系：

```json
"cooldownRules": [
  { "name": "opencodezen 429 冻结24小时", "templates": ["opencodezen"], "status": [429], "cooldownMs": 86400000, "strategy": "fixed" },
  { "name": "无效密钥永久隔离", "status": [401, 403], "keywords": ["invalid_api_key"], "action": "ban" },
  { "name": "额度耗尽长冷却", "keywords": ["insufficient balance"], "cooldownMs": 3600000, "strategy": "fixed" },
  { "name": "限流固定冷却", "status": [429], "cooldownMs": 120000, "strategy": "fixed" },
  { "name": "出口连续失败长冷却", "status": [502, 503], "minFails": 3, "cooldownMs": 600000, "strategy": "fixed" }
]
```

| 字段 | 含义 |
|---|---|
| `templates` | 只对这些模板名生效（不设 = 所有模板）——用来把某个供应商单独摘出来 |
| `status` | 命中这些 HTTP 状态码之一（不设 = 不看状态码） |
| `keywords` | 错误文本包含其中任一子串（不设 = 不看文本；大小写不敏感） |
| `minFails` | 连续失败次数达到该值才命中（不设 = 不看次数） |
| `action: "ban"` | 永久隔离，不参与路由，需人工解除（面板「解除隔离」或 `POST /api/instance/unban`） |
| `cooldownMs` | 命中后的冷却时长（不给则用全局/模板的） |
| `strategy` | 命中后改用该退避策略 |

错误文本来源：上游错误响应体（自动读取，不影响原样透传）与 fetch 异常信息（如 `ECONNRESET`）。永久隔离会写回 `config.json` 的实例 `banned` 字段，重启后仍然生效。

> **面板优先**：面板能改的都从面板改；策略 / 冷却这类只在 config 里。`config.json` 与密钥绝不进 git（已 gitignore，历史也从未入库）。

## 供应商模板（45 个）

免费验证过（40）：trae、cursor、qoder、codebuddy、dumate、cloudflare、codex、opencodezen、groq、gemini、modelscope、zhipu、xfyun、siliconflow、openrouter、nvidia、mistral、qianfan、volcengine、dashscope、airforce、blockrun、electronhub、freeai、waterfall、gizmo、inferbase、kilo、router9、septor、agnes、bazaarlink、lucidity、dreamprompting、llmtr、logfare、plugsky、bluesminds、tokenharbor、tokenrouter。

（面板「供应商」页逐家配密钥 / 启用 / 出口。）

## 端到端流程

1. 客户端 → `myrelay /v1/chat/completions`（gateway 按 `token` 鉴权）。
2. `router` 解析 `provider/model` → 按策略选实例（黏性 / 轮换，冷却避开）。
3. 实例 → 上游：`src/providers/<x>.ts` 实现协议 + 出口解析（命名池 / `本机` 直连 / 实例代理）。
4. SSE 原样透传回客户端；请求写 `logs/requests.log`。

## 架构与证据

- **[ARCHITECTURE.md](./ARCHITECTURE.md)**：Python PoC（证据基线）vs TS + Bun（生产）逐项对照，含 TLS 指纹结论。
- **`poc/`**：消融矩阵，钉死「429 = 网关指纹拒绝，不是额度耗尽」。
- **`docs/`**：代理池配置、会话黏性与缓存、429 排查等实测记录。

## 说明

仅供学习与自用。请遵守各上游服务条款；免费额度有风控，密钥与出口请勿外泄。
