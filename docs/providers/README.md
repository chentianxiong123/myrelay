# 上游渠道文档索引

> 每个模板/渠道在 `docs/providers/<渠道名>/README.md` 有独立文档（协议端点、认证、字段、模型、上游特性、面板动作、通用网关行为）。

生成基准：`config.json` 模板快照（共 83 个渠道 / 15 种实现类型）。修改 `config.json` 的模板后请同步更新对应文档。

## 实现类型一览

- **opencodezen**（1）：`src/providers/opencodezen.ts（+ src/opencode/cli/*）`
  - 上游特性（opencodezen / Zen 免费层）
- **openai**（67）：`src/providers/openai.ts`
  - 上游特性（通用 OpenAI 兼容渠道）
- **cloudflare**（1）：`src/providers/cloudflare.ts`
  - 上游特性（Cloudflare Workers AI）
- **codebuddy**（1）：`src/providers/codebuddy.ts（+ buddy-growth.ts）`
  - 上游特性（CodeBuddy / WorkBuddy，腾讯）
- **qoder**（1）：`src/providers/qoder.ts（+ qoder-growth.ts、src/protocols/qoder.ts、src/crypto/cosy.ts）`
  - 上游特性（Qoder 原生协议，源码级对接）
- **anthropic**（3）：`src/providers/anthropic.ts（+ src/protocols/claude.ts 相关转换）`
  - 上游特性（Anthropic Claude Messages 协议转换）
- **codex**（1）：`src/providers/codex.ts（+ src/protocols/responses.ts）`
  - 上游特性（Codex / ChatGPT 后端 Responses API）
- **trae**（1）：`src/providers/trae.ts（+ trae-growth.ts、trae-oauth.ts、src/protocols/trae.ts）`
  - 上游特性（Trae IDE 数据面，源码级对接）
- **cursor**（0）：`src/providers/cursor.ts（+ src/protocols/cursor.ts）`
  - 上游特性（Cursor 匿名 Web 端点）
- **dumate**（0）：`src/providers/dumate.ts`
  - 上游特性（百度搭子 DuMate 网页协议）
- **freepi**（1）：`src/providers/freepi.ts`
  - 上游特性（freepi.ai 免费账号）
- **deveco**（1）：`src/providers/deveco.ts`
  - 上游特性（华为 DevEco Code 内置免费模型）
- **freebuff**（1）：`src/providers/freebuff.ts`
  - Freebuff/Codebuff：session/agent-run/Buffy/decide/mcp__ 工具伪装
- **freecode**（1）：`src/providers/freecode.ts`
  - freecode.sh：DPoP + 六段设备指纹 + Anthropic Messages

- **copilot**（1）：`src/providers/copilot.ts`
  - GitHub Copilot：GitHub Device Flow + Copilot token 交换

## 全部渠道

| 渠道 | 类型 | 层级 | 上游 | 模型数 | 实例数 | 文档 |
|---|---|---|---|---:|---:|---|
| `agnes` | `openai` | free | https://apihub.agnes-ai.com/v1 | 1 | 3 | [README](./agnes/README.md) |
| `aihorde` | `openai` | free | https://oai.aihorde.net/v1 | 7 | 1 | [README](./aihorde/README.md) |
| `airforce` | `openai` | free | https://api.airforce/v1 | 2 | 1 | [README](./airforce/README.md) |
| `alicode` | `openai` | paid | https://coding.dashscope.aliyuncs.com/v1 | 3 | 1 | [README](./alicode/README.md) |
| `alicode-intl` | `openai` | paid | https://coding-intl.dashscope.aliyuncs.com/v1 | 3 | 1 | [README](./alicode-intl/README.md) |
| `alims-intl` | `openai` | paid | https://dashscope-intl.aliyuncs.com/compatible-mode/v1 | 3 | 1 | [README](./alims-intl/README.md) |
| `alitp-intl` | `openai` | paid | https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1 | 2 | 1 | [README](./alitp-intl/README.md) |
| `atria` | `openai` | paid | https://api.atria-asi.ai/v1 | 1 | 1 | [README](./atria/README.md) |
| `baidu` | `openai` | paid | https://qianfan.baidubce.com/v2 | 3 | 1 | [README](./baidu/README.md) |
| `bazaarlink` | `openai` | free | https://bazaarlink.ai/api/v1 | 2 | 1 | [README](./bazaarlink/README.md) |
| `blackbox` | `openai` | paid | https://api.blackbox.ai/v1 | 2 | 1 | [README](./blackbox/README.md) |
| `blockrun` | `openai` | free | https://blockrun.ai/api/v1 | 9 | 1 | [README](./blockrun/README.md) |
| `bluesminds` | `openai` | paid | https://api.bluesminds.com/v1 | 2 | 1 | [README](./bluesminds/README.md) |
| `byteplus` | `openai` | free | https://ark.ap-southeast.bytepluses.com/api/coding/v3 | 2 | 1 | [README](./byteplus/README.md) |
| `cerebras` | `openai` | paid | https://api.cerebras.ai/v1 | 3 | 1 | [README](./cerebras/README.md) |
| `chutes` | `openai` | paid | https://llm.chutes.ai/v1 | 1 | 1 | [README](./chutes/README.md) |
| `claude` | `anthropic` |  |  | 0 | 0 | [README](./claude/README.md) |
| `cloudflare` | `cloudflare` | free | https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1 | 1 | 1 | [README](./cloudflare/README.md) |
| `codebuddy` | `codebuddy` | free | https://copilot.tencent.com/v2 | 2 | 1 | [README](./codebuddy/README.md) |
| `codex` | `codex` |  |  | 0 | 0 | [README](./codex/README.md) |
| `copilot` | `copilot` | free |  | 6 | 1 | [README](./copilot/README.md) |
| `cursor` | `cursor` |  | https://cursor.com | 2 | 0 | [README](./cursor/README.md) |
| `dahl` | `openai` | paid | https://inference.dahl.global/v1 | 2 | 1 | [README](./dahl/README.md) |
| `deveco` | `deveco` |  | https://cn.devecostudio.huawei.com | 1 | 1 | [README](./deveco/README.md) |
| `dreamprompting` | `openai` | free | https://dreamprompting.com/api/v1 | 1 | 1 | [README](./dreamprompting/README.md) |
| `dumate` | `dumate` |  | https://dumate-svc.baidu.com | 7 | 0 | [README](./dumate/README.md) |
| `electronhub` | `openai` | free | https://api.electronhub.ai/v1 | 1 | 1 | [README](./electronhub/README.md) |
| `featherless` | `openai` | paid | https://api.featherless.ai/v1 | 2 | 1 | [README](./featherless/README.md) |
| `freeai` | `openai` | free | https://api.free.ai | 1 | 1 | [README](./freeai/README.md) |
| `freebuff` | `freebuff` | free | https://www.codebuff.com | 11 | 0 | [README](./freebuff/README.md) |
| `freecode` | `freecode` | free | https://api.freecode.sh | 1 | 0 | [README](./freecode/README.md) |
| `freeinference` | `openai` | free | https://freeinference.org/v1 | 5 | 1 | [README](./freeinference/README.md) |
| `freepi` | `freepi` |  | https://api.freepi.ai | 3 | 1 | [README](./freepi/README.md) |
| `gemini` | `openai` | free | https://generativelanguage.googleapis.com/v1beta/openai | 3 | 1 | [README](./gemini/README.md) |
| `gizmo` | `openai` | free | https://api.gizmoplatforms.com/api/v1 | 1 | 1 | [README](./gizmo/README.md) |
| `groq` | `openai` | free | https://api.groq.com/openai/v1 | 2 | 1 | [README](./groq/README.md) |
| `groq-paid` | `openai` | paid | https://api.groq.com/openai/v1 | 2 | 1 | [README](./groq-paid/README.md) |
| `huggingface` | `openai` | paid | https://router.huggingface.co/v1 | 1 | 1 | [README](./huggingface/README.md) |
| `inferbase` | `openai` | free | https://api.inferbase.ai/v1 | 1 | 1 | [README](./inferbase/README.md) |
| `kilo` | `openai` | free | https://api.kilo.ai/api/gateway | 8 | 1 | [README](./kilo/README.md) |
| `kimchi` | `openai` | free | https://llm.kimchi.dev/openai/v1 | 2 | 1 | [README](./kimchi/README.md) |
| `kimi` | `openai` |  | https://api.kimi.com/coding/v1 | 0 | 0 | [README](./kimi/README.md) |
| `llm7` | `openai` | free | https://api.llm7.io/v1 | 3 | 1 | [README](./llm7/README.md) |
| `llmkiwi` | `openai` | free | https://api.llm.kiwi/v1 | 5 | 1 | [README](./llmkiwi/README.md) |
| `llmtr` | `openai` | free | https://llmtr.com/v1 | 1 | 1 | [README](./llmtr/README.md) |
| `logfare` | `openai` | free | https://logfare.ai/v1 | 3 | 1 | [README](./logfare/README.md) |
| `longcat` | `openai` | free | https://api.longcat.chat/v1 | 1 | 1 | [README](./longcat/README.md) |
| `lucidity` | `openai` | free | https://composite.lucidity.sh/v1 | 1 | 1 | [README](./lucidity/README.md) |
| `minimax` | `anthropic` | paid | https://api.minimax.io/anthropic/v1 | 3 | 1 | [README](./minimax/README.md) |
| `minimax-cn` | `anthropic` | paid | https://api.minimaxi.com/anthropic/v1 | 3 | 1 | [README](./minimax-cn/README.md) |
| `minimax-code` | `openai` |  | https://agent.minimax.cn/mavis/api/v1/llm/v1 | 0 | 0 | [README](./minimax-code/README.md) |
| `mistral` | `openai` | free | https://api.mistral.ai/v1 | 1 | 1 | [README](./mistral/README.md) |
| `mistral-paid` | `openai` | paid | https://api.mistral.ai/v1 | 2 | 1 | [README](./mistral-paid/README.md) |
| `modelscope` | `openai` | free | https://api-inference.modelscope.cn/v1 | 1 | 1 | [README](./modelscope/README.md) |
| `nebius` | `openai` | paid | https://api.studio.nebius.ai/v1 | 1 | 1 | [README](./nebius/README.md) |
| `nous` | `openai` |  | https://inference-api.nousresearch.com/v1 | 8 | 0 | [README](./nous/README.md) |
| `nvidia` | `openai` | free | https://integrate.api.nvidia.com/v1 | 3 | 1 | [README](./nvidia/README.md) |
| `opencode-go` | `openai` |  | https://opencode.ai/zen/go/v1 | 3 | 0 | [README](./opencode-go/README.md) |
| `opencode-zen` | `openai` |  | https://opencode.ai/zen/v1 | 2 | 0 | [README](./opencode-zen/README.md) |
| `opencodezen` | `opencodezen` | free | https://opencode.ai/inference/openai/v1 | 1 | 4 | [README](./opencodezen/README.md) |
| `openrouter` | `openai` | free | https://openrouter.ai/api/v1 | 3 | 1 | [README](./openrouter/README.md) |
| `plugsky` | `openai` | free | https://plugsky.com/v1 | 2 | 1 | [README](./plugsky/README.md) |
| `pollinations` | `openai` | free | https://text.pollinations.ai/openai | 2 | 1 | [README](./pollinations/README.md) |
| `poolside` | `openai` | free | https://inference.poolside.ai/v1 | 2 | 1 | [README](./poolside/README.md) |
| `qianfan` | `openai` | free | https://qianfan.baidubce.com/v2 | 1 | 1 | [README](./qianfan/README.md) |
| `qoder` | `qoder` | free | https://api3.qoder.sh | 5 | 1 | [README](./qoder/README.md) |
| `router9` | `openai` | free | https://api.router9.com/v1 | 1 | 1 | [README](./router9/README.md) |
| `sambanova` | `openai` | free | https://api.sambanova.ai/v1 | 2 | 1 | [README](./sambanova/README.md) |
| `sambanova-paid` | `openai` | paid | https://api.sambanova.ai/v1 | 1 | 1 | [README](./sambanova-paid/README.md) |
| `septor` | `openai` | free | https://api.septorlabs.com/v1 | 1 | 1 | [README](./septor/README.md) |
| `siliconflow` | `openai` | free | https://api.siliconflow.cn/v1 | 2 | 1 | [README](./siliconflow/README.md) |
| `simplellm` | `openai` | free | https://api.simplellm.eu/v1 | 2 | 1 | [README](./simplellm/README.md) |
| `together` | `openai` | paid | https://api.together.xyz/v1 | 2 | 1 | [README](./together/README.md) |
| `tokenharbor` | `openai` | paid | https://tokenharbor.ai/v1 | 2 | 1 | [README](./tokenharbor/README.md) |
| `tokenrouter` | `openai` | paid | https://api.tokenrouter.com/v1 | 2 | 1 | [README](./tokenrouter/README.md) |
| `trae` | `trae` |  |  | 3 | 0 | [README](./trae/README.md) |
| `v1m` | `openai` | paid | https://v1m.ir/v1/systemone | 2 | 1 | [README](./v1m/README.md) |
| `venice` | `openai` | paid | https://api.venice.ai/api/v1 | 2 | 1 | [README](./venice/README.md) |
| `volcengine` | `openai` | free | https://ark.cn-beijing.volces.com/api/v3 | 1 | 1 | [README](./volcengine/README.md) |
| `volcengine-ark` | `openai` | paid | https://ark.cn-beijing.volces.com/api/coding/v3 | 2 | 1 | [README](./volcengine-ark/README.md) |
| `waterfall` | `openai` | free | https://api.getwaterfall.org/v1 | 1 | 1 | [README](./waterfall/README.md) |
| `xfyun` | `openai` | free | https://spark-api-open.xf-yun.com/v1 | 1 | 1 | [README](./xfyun/README.md) |
| `zhipu` | `openai` | free | https://open.bigmodel.cn/api/paas/v4 | 3 | 1 | [README](./zhipu/README.md) |

