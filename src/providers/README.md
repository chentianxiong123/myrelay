# providers 实现与渠道文档索引

源码目录实现 15 种模板类型；每个上游渠道（`config.json` 的每个 template）的详细文档在
[`docs/providers/`](../../docs/providers/README.md)。

| 实现类型 | 源码 | 说明 |
|---|---|---|
| `opencodezen` | `opencodezen.ts` + `../opencode/cli/*` | OpenCode Zen 免费层/Key lane，v1/v2 指纹 |
| `openai` | `openai.ts` | 通用 OpenAI 兼容转发（61 个渠道复用） |
| `cloudflare` | `cloudflare.ts` | Cloudflare Workers AI（accountId + API Token） |
| `codebuddy` | `codebuddy.ts` + `buddy-growth.ts` | 腾讯 CodeBuddy/WorkBuddy CLI 协议 + 签到 |
| `qoder` | `qoder.ts` + `qoder-growth.ts` | Qoder 原生 COSY 协议 + 成长 |
| `anthropic` | `anthropic.ts` | Anthropic Messages 双向转换（x-api-key） |
| `codex` | `codex.ts` | ChatGPT Codex Responses API + OAuth |
| `trae` | `trae.ts` + `trae-growth.ts` | Trae IDE 数据面协议 + 签到 |
| `cursor` | `cursor.ts` | Cursor 匿名 Web 端点 |
| `dumate` | `dumate.ts` | 百度搭子 DuMate 网页协议 |
| `freepi` | `freepi.ts` | freepi.ai 广告门/串行/版本门 |
| `deveco` | `deveco.ts` | 华为 DevEco Code 免费模型 |
| `freebuff` | `freebuff.ts` | Freebuff/Codebuff：session/agent-run/Buffy/decide/mcp__ 工具伪装 |
| `freecode` | `freecode.ts` | freecode.sh：DPoP + 六段设备指纹 + Anthropic Messages |
| `copilot` | `copilot.ts` | GitHub Copilot：Device Flow + token 交换 + OpenAI 兼容 |

公共辅助：`actions.ts`（渠道动作注册）、`oauth*.ts`（OAuth 登录/刷新）。
