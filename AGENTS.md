# AGENTS.md

面向 AI 编码代理的项目手册。改代码前先读本文件 + `README.md` + `ARCHITECTURE.md`。

## 项目

自托管 OpenAI 兼容中转：聚合多家上游免费额度为一个端点。
后端 TS + Bun 运行时；前端 React + Vite（`web/`）。零运行时依赖（只用 Bun 自带 fetch / TLS）。

## 命令（根目录）

| 命令 | 作用 |
|---|---|
| `bun run src/index.ts` | 启动（默认 `0.0.0.0:8787`，读 `config.json`） |
| `bun run typecheck` | 后端类型检查（`tsc --noEmit --skipLibCheck`） |
| `bun run test` | 测试（`bun test test/`，238 用例） |
| `bun run build:web` | 前端构建（`cd web && bun run build`） |
| `scripts/*.sh` | 运维（start/stop/restart/build/deploy/backup/healthcheck/logs） |
| `bun run myrelay <cmd>` | 运维 CLI（status/health/logs/config get/set/show/path/validate/instances/pools/templates/settings/stats/unban/backup/restart/version） |

## 目录

- `src/` 后端，按职责分文件：`server.ts`（Bun.serve 路由）、`routes/v1.ts`（对外协议）、
  `routes/panel.ts`（`/api/*`）、`router.ts`（provider/model 解析 + 实例选择）、`gateway.ts`（健康/冷却/黏性池）、
  `config.ts`（配置加载 + 热重载）、`monitor.ts`（日志 + 统计）、`session.ts`（会话身份解析）、
  `net.ts`（fetch + 出口）、`provider.ts`（Provider 接口）、`rotation.ts`（轮换）、`probe.ts`（探活）
- `src/providers/` 上游实现，每协议一个文件（openai/anthropic/opencodezen/codebuddy/trae/codex/qoder/cloudflare/freepi…）
- `src/protocols/` 协议转换（Claude/Responses/Cursor/Trae/Qoder ↔ OpenAI Chat）
- `src/opencode/`、`src/search/`、`src/crypto/`：OpenCode Zen 指纹 / 聚合搜索 / 签名
- `web/` 前端（React + Vite），页面 `web/src/pages/`
- `test/` 测试；`docs/` 当前有效说明；`docs/internal/` 历史记录（**不再维护，以代码为准**）。ECH 直连出口见 `docs/ECH.md`
- `poc/` 429 消融实验证据基线；`tools/mock-proxy-chain/` 本地代理链模拟

## 约定

- **`config.json` 含密钥，绝不 `git add`**（gitignored）。配置字段以 `config.example.json` 为准。
- 改配置生效：写 `config.json` 后调 `reloadRuntime`（**不要** `setCfg` + `configureX` 分开）。
- 上游协议：**源码级对接**，不套现成网关模板；SSE 原样透传。
- commit 用 Conventional Commits（`fix:`/`feat:`/`refactor:`/`docs:`/`chore:`/`test:`）。
- 改行为要同步 `docs/` 对应说明；时效性断言一律以代码为准。
- 测试**不打真实上游**（用 `tools/mock-proxy-chain/` 模拟）。
- **不擅自触发上游网络请求**：不自动跑 chat/completions / probe / test-all / 批量探测。

## 验证

改完：`bun run typecheck` + `bun run test`；改 `web/` 再加 `bun run build:web`。
