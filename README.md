# myrelay
<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT">
  <img src="https://img.shields.io/badge/version-0.1.0-orange.svg" alt="version">
  <img src="https://img.shields.io/badge/runtime-Bun-000.svg" alt="Bun">
</p>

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
| **聚合免费额度** | 70 个模板、40+ 家免费验证过的上游，统一成 1 个 OpenAI 兼容入口。 |
| **TLS 指纹天然正确** | 跑在 Bun 上，`fetch` 的 ClientHello 指纹就是上游认的 JA4 cipher hash，零 shim。免费层 429 的真相是指纹拒绝、不是额度耗尽（见 `poc/` 消融矩阵）。 |
| **统一 API** | `/v1/chat/completions`（SSE 原样透传）+ `/v1/models`。 |
| **模型路由 + 黏性轮换** | `provider/model` 解析；`sticky`（默认）同一会话固定实例避免身份漂移，`round-robin` 分散出口；实例失败自动冷却、到期恢复、黏性坏实例自动解绑。 |
| **命名代理池** | 一个池 = 一个出口：代理服务器（http/socks5）或「**本机**」（直连）。跨实例复用；删除前检查是否仍被引用；严格代理模式绝回退直连。 |
| **多出口 / IP 版本** | 每个实例可选出口；本机自身也抽象成一个出口（`本机`）。 |
| **面板** | Web UI：概览 / 供应商 / 搜索供应商 / 代理池 / 日志 / 设置。供应商可整组一键启停（含搜索供应商）；可配面板登录；密钥只存本机 `config.json`，不进仓库。 |
| **升级检测开关** | 只**检测** GitHub 新 commit（`autoCheckUpgrade`），**绝不自动升级**。 |
| **请求日志** | `logs/requests.log`（逐请求，按等级阈值过滤）与 `logs/system.log`（系统事件）**都**在 5MB 处轮转、保留一份 `.1`；等级 `off/error/warn/info/debug`（debug 含请求体，**会落盘用户消息正文**）；`logPath` 可写相对或绝对路径，重启后依然生效；面板可视（含等级过滤 / 按时间清空）。 |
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


## 部署与运维

- **[部署讲解](./docs/DEPLOYMENT.md)**：安装 → 配置 `config.json` → 构建前端 → supervisor 守护 → 升级 / 备份 / 排障。
- **[ECH 直连出口](./docs/ECH.md)**：出口标记 `ech`、经本机 echproxy（绝对 URI 正向代理）、`config.ech.proxyUrl` 配置。
- **[Docker 部署](./docs/DEPLOYMENT_DOCKER.md)**：仓库内置 `Dockerfile` + `docker-compose.yml`，含镜像构建与卷挂载说明。
- **[多平台服务脚本与进程名](./docs/DEPLOYMENT_SERVICES.md)**：systemd / supervisor / launchd / Windows 脚本；`scripts/install-runner.sh` 让进程名显示为 `myrelay`。
- **[OpenCode Zen 免费层调研与实现](./docs/opencode-zen-免费层调研与实现.md)**：上游 IP 限流机制、lane/指纹/会话对齐、实测与差异记录。
- **[上游渠道文档索引](./docs/providers/README.md)**：每个上游渠道（74 个 template）各自一份 README（协议端点、认证、模型、上游特性、字段、动作）。
- **`scripts/` 运维脚本**（全部 `bash`，可执行）：

| 脚本 | 作用 |
|---|---|
| `setup.sh` | 首次安装：装依赖 + 生成 `config.json` |
| `start.sh` / `stop.sh` / `restart.sh` | 启停（优先 supervisor，否则后台 bun） |
| `build.sh` | 构建 `web/dist` + 后端类型检查 |
| `deploy.sh` | `git pull` + 装依赖 + 构建 + 重启 |
| `backup.sh` | 备份 `config.json` + 日志到 `backup/`（保留 10 份） |
| `healthcheck.sh` | `GET /health` 探活 |
| `logs.sh` | 查看 `logs/` 日志 |

`package.json` 暴露了同名快捷命令
- **`bun run myrelay` 运维 CLI（全功能）**：`status` / `health` / `logs` / `config get|set|show|path|validate` / `instances` / `pools` / `templates` / `settings` / `stats` / `unban` / `backup` / `restart` / `version`。：`bun run start / build / test / typecheck / deploy / backup / health / logs`。
## 目录结构

```
src/
  index.ts              入口：加载配置 → 起服务 → 信号处理
  server.ts             Bun.serve 路由（静态页 / 协议与面板分发 / 兜底 404）
  routes/v1.ts          对外协议端点（OpenAI / Claude / Codex / 嵌入 / 搜索）
  routes/panel.ts       面板 API 端点（/api/*，依赖注入拿运行时状态）
  http.ts               json() 等 HTTP 小工具
  router.ts             provider/model 解析 + 实例选择 + /v1/models
  gateway.ts            实例健康、冷却、黏性池
  config.ts             配置加载 + 类型 + 热重载
  monitor.ts            请求/系统日志 + 统计桶
  session.ts            5 级会话身份解析 + session 铸造
  net.ts                fetch 封装 + 出口（代理池 / 直连）+ ECH
  provider.ts           Provider 接口（接新 provider 只实现这个）
  rotation.ts           按模型轮换（stickyLimit）
  probe.ts              上游探活
  mcp.ts / mcp-catalog.ts   MCP 工具端点 + 搜索工具目录
  upgrade.ts / version.ts  升级检测（只检测，不自动升级）

  providers/            上游实现（21 个文件）
    openai.ts           通用 OpenAI 兼容
    anthropic.ts        Anthropic 原生
    opencodezen.ts      OpenCode Zen
    codebuddy.ts        WorkBuddy / CodeBuddy
    trae.ts             Trae IDE
    codex.ts / qoder.ts / cursor.ts / dumate.ts / cloudflare.ts
    log.ts              provider 统一日志（stdout）
    actions.ts          模板动作（growth 等）
    oauth*.ts           OAuth 流程（pkce / device / actions / defs）
    *-growth.ts         额度增长任务

  protocols/            协议转换（5 个文件）
    claude.ts           Claude Messages ↔ OpenAI Chat
    responses.ts        OpenAI Responses ↔ OpenAI Chat
    cursor.ts / trae.ts / qoder.ts

  opencode/             OpenCode Zen 相关
    fingerprint.ts      UA / 工具名 / headers / 响应还原
    wire.ts             免费层 body 构造（通行证 + 覆盖指令）
    cli/                官方 CLI 指纹复刻（request / assets / identity / types）

  search/               聚合搜索
    index.ts / make.ts / types.ts
    sources/            11 个搜索源（duckduckgo / bing / brave / tavily / exa …）

  crypto/cosy.ts        签名算法

web/                    面板前端（React + Vite）
  src/pages/            概览 / 供应商 / 搜索供应商 / 代理池 / 日志 / 设置 / 服务
  dist/                 构建产物（已 gitignore，由 `bun run build` 生成）

poc/                    Python/JS 消融实验 —— 429 结论的证据基线（见 poc/README.md）
tools/mock-proxy-chain/ 代理链本地模拟
docs/                   对外文档（代理池配置、搜索供应商、黏性缓存、签到机制……）
  docs/internal/       历史实测与决策记录 —— 保留作证据，不再维护
test/                   17 个测试文件，238 个用例
scripts/                 运维脚本（start/stop/restart/build/deploy/backup/healthcheck/logs/install-runner）
deploy/                  多平台守护脚本（supervisor/systemd/launchd/windows）
Dockerfile / docker-compose.yml / .dockerignore   容器化（见 docs/DEPLOYMENT_DOCKER.md）
ARCHITECTURE.md          结构对照：Python PoC vs TS + Bun
config.example.json      配置模板（config.json 含密钥，绝不入库）
package.json             依赖 + npm/bun 快捷脚本
```

> `docs/tls-cipher-list.md` 是参考件不是运行时代码 —— Bun 的 17 个 cipher 清单，
> 留着是为了上游改了列表时能一眼对比。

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
  { "name": "429 全部冻结24小时", "status": [429], "cooldownMs": 86400000, "strategy": "fixed" },
  { "name": "无效密钥永久隔离", "status": [401, 403], "keywords": ["invalid api key", "invalid key", "unauthorized", "invalid token", "authentication failed"], "action": "ban" },
  { "name": "额度耗尽长冷却", "keywords": ["insufficient balance", "quota exceeded", "insufficient quota", "exceeded your current quota"], "cooldownMs": 3600000, "strategy": "fixed" },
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

## 供应商模板（70 个）

按实现方式分 8 类 —— `config.json` 里每个模板的 `type` 决定走哪套协议：

| type | 数量 | 实现文件 | 说明 |
|---|---|---|---|
| `openai` | 61 | `src/providers/openai.ts` | OpenAI 兼容上游，统一走通用实现 |
| `anthropic` | 3 | `src/providers/anthropic.ts` | Anthropic 原生协议（claude、claude-code 系） |
| `opencodezen` | 1 | `src/providers/opencodezen.ts` | OpenCode Zen 免费层（含 27 个代理池实例） |
| `codebuddy` | 1 | `src/providers/codebuddy.ts` | WorkBuddy / CodeBuddy（腾讯） |
| `trae` | 1 | `src/providers/trae.ts` | Trae IDE 数据面（国内版 / 国际版） |
| `codex` | 1 | `src/providers/codex.ts` | Codex |
| `qoder` | 1 | `src/providers/qoder.ts` | Qoder |
| `cloudflare` | 1 | `src/providers/cloudflare.ts` | Cloudflare Workers AI |

模板名（面板「供应商」页逐家配密钥 / 启用 / 出口）：

```
opencodezen, cloudflare, codebuddy, qoder, openrouter, nvidia, groq, mistral,
sambanova, dreamprompting, inferbase, logfare, waterfall, plugsky, gizmo, freeai,
blockrun, pollinations, freeinference, llmkiwi, aihorde, septor, lucidity, simplellm, modelscope, zhipu, airforce, llmtr,
electronhub, router9, gemini, agnes, bazaarlink, byteplus, kilo, kimchi, poolside,
longcat, siliconflow, qianfan, volcengine, xfyun, alicode, alicode-intl,
alims-intl, alitp-intl, baidu, nebius, dahl, featherless, chutes, tokenharbor,
tokenrouter, venice, llm7, blackbox, bluesminds, atria, mistral-paid, groq-paid,
sambanova-paid, cerebras, together, volcengine-ark, huggingface, v1m, minimax,
minimax-cn, trae, nous, minimax-code, kimi, codex, claude, copilot
```

### 供应商整体开关（含搜索供应商）

两个入口等价，走同一个端点：

- **设置 → 供应商管理**：一份列表里所有供应商一个开关（模型供应商和搜索供应商都在里面）。
- **供应商页 / 搜索供应商页 → 模板详情页右上角**：「整体已启用 / 整体已停用」开关。

`POST /api/provider/toggle { template, enabled }` —— 把该模板下**每个实例**的 `enabled` 置成同一个值，写 `config.json` 后热生效（不重启进程）。

- 停用后：不进路由、不出现在 `/v1/models`、不占用出口；搜索供应商停用后 `POST /v1/search` 返回 `400 provider … 没有启用的实例`。
- 语义提醒：**启用会一并启用此前单独停用的实例**（不是「恢复上次状态」）。
- 「停用」只改 `enabled`，实例条目仍留在 `config.json`（所以「模板存在但 0 实例」按事故校验）。

### 测试与测速（面板）

批量任务全部是 **SSE 流式**（`stream: true`）：测一个推一条，界面边测边显示 + `3/12` 进度 + 可「停止」，
不再一次性等全部跑完（27 个池 / 30 个实例要几十秒，以前界面就是一个「测速中…」）。

| 端点 | 干什么 | 面板入口 |
|---|---|---|
| `POST /api/models/probe-all` | 问每个实例的上游 `/models`：模型数 + 耗时 | 供应商页 → 一键测试 |
| `POST /api/models/test-all` | **真跑一次对话**（silent：不记统计/不触发冷却） | 供应商页 → 一键测试示例 |
| `POST /api/search/test-all` | 对搜索实例真搜一次，回命中数 + 耗时 | 搜索供应商页 → 一键测试示例 |
| `POST /api/proxy-pool/test-all` | 每个池跑一次 204 轻量探针，回延迟 | 代理池页 → 一键测速 |

「探测」只证明 `/models` 列表接口通；「测试示例」才证明**模型/搜索真能用**。两者都是手动触发，不挂定时任务。

### 运行态只在内存（不持久化）

`health` / `exitHealth` / `pairHealth`（实例冷却、出口连通性冷却、实例×出口额度冷却）
以及每日任务上次运行时间全部只留内存：**不读也不写 `state.json`**。

- 进程重启（supervisor、面板「重启」）后清零，从干净状态重新观察。
- 配置热重载（仅重读 config.json）会把当前内存 health 带进新 Router，不丢运行期观察。
- myrelay 不写 mihomo 配置、不 reload mihomo、不触发 mihomo healthcheck；
  mihomo 的订阅/节点/链式/健康检查由 mihomo 自己配置，myrelay 只读发现 listeners 与节点状态。

### 每日任务（按模板，每天测一次 → 自动排除坏实例）

两级配置，模板级覆盖全局默认（时间按**本机时区**）：

```jsonc
"dailyTest": { "enabled": true, "hour": 4, "minute": 0, "concurrency": 3 },
"templates": {
  "opencodezen": { "dailyTest": { "enabled": true, "hour": 5 } }
}
```

到点自动跑一次「测试示例」，失败的实例喂给 `gateway.fail()` → **你的冷却规则链**
（和手动一键测试、真实请求失败是同一条路），于是「429 → 24h」这类规则会自动把坏实例排除掉，
到期自动恢复。

- 面板：供应商页模板详情 → 「每日任务」按钮（启用 / 时:分 / 立即跑一次 / 上次结果）。
- 一天只跑一次；**启动时如果今天的点已经过了，不补跑**（避免重启风暴）。
- 调度参数每次 tick 现读配置，改完或热重载立即生效。
- API：`GET /api/daily-test`、`POST /api/template/daily-test`、`POST /api/daily-test/run`。

### 测试失败也记冷却（复用现有冷却规则，不是另一套机制）

供应商页「一键测试示例」旁边有个「**不过就记冷却**」勾选（默认勾上）：测完把不过的实例按
**真实失败**喂进 `gateway.fail()`，时长/策略完全由 `config.cooldownRules` 决定。

以前测试是 silent 的（不记统计、不触发冷却），所以「测出 429」对运行态毫无影响 —— 实例照样
留在池子里被真实请求继续打。现在把这条线接上即可，仓库里那条规则就够用：

```jsonc
{ "name": "opencodezen 429 冻结24小时（特例）", "status": [429],
  "templates": ["opencodezen"], "cooldownMs": 86400000, "strategy": "fixed" }
```

- 想改时长就改规则（`cooldownMs` / `strategy`），不要改代码。
- 没命中任何规则的失败走默认冷却（`cooldownMs` 起，按 `cooldownStrategy` 递增，封顶 `cooldownMaxMs`）。
- 手动把一批失败结果喂进冷却引擎：`POST /api/instance/cooldown { results: [{ id, status, error }] }`。

## 端到端流程

1. 客户端 → `myrelay /v1/chat/completions`（gateway 按 `token` 鉴权）→ `src/routes/v1.ts` 解析协议。
2. `router` 解析 `provider/model` → 按策略选实例（黏性 / 轮换，冷却避开）。
3. 实例 → 上游：`src/providers/<x>.ts` 实现协议 + 出口解析（命名池 / `本机` 直连 / 实例代理）。
4. SSE 原样透传回客户端；请求写 `logs/requests.log`。

## 架构与证据

- **[ARCHITECTURE.md](./ARCHITECTURE.md)**：Python PoC（证据基线）vs TS + Bun（生产）逐项对照，含 TLS 指纹结论。
- **`poc/`**：429 消融实验脚本，钉死「429 = 网关指纹拒绝，不是额度耗尽」。
  说明见 [`poc/README.md`](./poc/README.md)（含「哪些脚本需要重新抓包才能跑」）。
- **`docs/`**：代理池配置、搜索供应商接入、会话黏性与缓存等**当前有效**的说明。
  其中 [成长中心签到机制与客户端伪装.md](./docs/成长中心签到机制与客户端伪装.md)
  讲清了「签到为什么不需要 IDE、聊天为什么必须伪装 CLI」。
- **`docs/internal/`**：历史实测与决策记录（429 排查全链路、搜索端点五方案取舍、
  代理出口架构）。**保留作证据，不再维护** —— 里面的数量、版本等时效性断言
  可能已过期，一律以代码为准。
- **`scripts/`**：运维脚本（部署 / 备份 / 健康检查 / 日志），见[部署讲解](./docs/DEPLOYMENT.md)。
- **`docs/DEPLOYMENT.md` / `docs/DEPLOYMENT_DOCKER.md`**：部署与容器化说明。
- **`test/`**：17 个测试文件 / 238 个用例，`bun test test/`。

- **`AGENTS.md`**：面向 AI 编码代理的项目手册（命令 / 目录 / 约定 / 验证）。

## 说明

仅供学习与自用。请遵守各上游服务条款；免费额度有风控，密钥与出口请勿外泄。
