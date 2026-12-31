# 上游渠道：`freecode`

> 实现类型：`freecode` · 源码：`src/providers/freecode.ts` · 对齐 `ZFXing-lite/freecode2api-new`（2026-12-26）

## 概览

- 上游：`https://api.freecode.sh`；认证/版本：`https://auth.freecode.sh`、`https://releases.freecode.sh`
- 认证：桌面端 OAuth 设备流 refresh token（`freecode-cli`）+ P-256 **DPoP**（RFC 9449，ES256）+ 六段设备指纹
- 上游协议：**只有 Anthropic Messages**：`POST /api/workspace/inference/v1/messages`；本模板转成 OpenAI SSE 给下游
- 默认模型：`free`（可配）

## 凭据

`instance.apiKey` 存以下任一形态：

1. `fcv3:<base64>`（桌面端 session.json 明文值）
2. 明文 JSON：`{"refreshToken":"...","dpopPrivateJwk":{"kty":"EC","crv":"P-256","x":"...","y":"...","d":"..."},"deviceSalt"?: "...","installId"?: "h1_..."}`

模板也读取实例字段 `deviceSalt` / `installId`（面板表单可选）。缺省安装号由凭据确定性生成 `h1_<64hex>`；token 刷新/设备登记/会话 UUID 只在进程内存缓存，不落盘。

## 上游协议细节

- **token 刷新**：`POST https://auth.freecode.sh/api/auth/oauth2/token`（form-urlencoded：`grant_type=refresh_token`、`refresh_token`、`client_id=freecode-cli`），头 `dpop: <proof>`（无 ath）；响应 `access_token/refresh_token/expires_in`，refresh token 会轮换（模板内存保留最新值）。
- **DPoP**：header `{typ:"dpop+jwt",alg:"ES256",jwk:{kty,crv,x,y}}`，payload `{htm,htu,iat,jti,ath?}`；`ath=base64url(sha256(accessToken))`；签名 IEEE-P1363 64 字节。
- **客户端头**：`User-Agent: FreeCode/<version>`、`x-freecode-version`（默认 `0.1.0-rc.2038`）、`x-freecode-platform`、`x-freecode-architecture`、`x-freecode-device-label`、`x-freecode-timezone`、`x-freecode-installation`、`x-freecode-machine-identity`（base64url JSON `{v,f,q,c}`）。
- **六段设备指纹**：`cpu / machine / network / os / runtime / system` 各自 sha256 后组合再 sha256；`quality=strong` 需 machineId（/etc/machine-id）或 SMBIOS product_uuid；`deviceSalt` 会把六段全部盐派生（UUID/MAC/机型/主机名/版本/locale/tz），让每个账号在上游眼里是独立设备（上游按设备限流）。
- **设备登记**：推理前先 `GET /api/workspace/get-session`（`/api/auth/get-session`）登记设备；推理返回 `403 device_verification_required` 时自动重登记并重试一次。
- **推理请求**：`POST /api/workspace/inference/v1/messages`，头 `Authorization: DPoP <accessToken>`、`dpop: <proof>`、`x-freecode-surface: desktop`、`x-freecode-conversation: <uuid>`、`x-freecode-conversation-created-at: <ms>`；body 为 Anthropic Messages 形状（system 顶层、content blocks、tools→input_schema、tool_use/tool_result，首条需 user；`stream:true`）。
- **版本自愈**：409 `client_update_required` 时读取 `https://releases.freecode.sh/native/desktop/channels/rc.json`（`{manifest: base64(JSON)}`）更新版本号并重试一次。
- **响应**：Anthropic SSE → OpenAI SSE（复用 `claudeToOpenAIStream`）；错误透传状态/头（含 `retry-after`）。
- **额度/风控**：上游按账号/设备限流，错误码包括 `model_device_rate_limited`、`model_user_daily_budget_exhausted`、`vpn_blocked/region_blocked`、`client_update_required` 等；**同一个账号必须绑定固定出口 IP**（模板本身只负责协议，不自动轮换出口）。
- 未实现（后续）：设备码登录 UI（当前需导入桌面凭据）、号池保活、用量/模型目录接口。

## 配置字段

| 字段 | 说明 |
|---|---|
| `apiKey` | `fcv3:<b64>` 或凭据 JSON（必填，secret） |
| `deviceSalt` | 可选；每账号独立设备指纹盐 |
| `installId` | 可选；`h1_<64hex>` 安装号 |
| `upstream` | 默认 `https://api.freecode.sh` |
| `models` | 默认 `["free"]` |

## 通用网关行为

- 模型路由：`freecode/<model>` 或裸模型名。
- 出口/冷却/额度：共用 exit/proxyPool、exitHealth、pairHealth、quotaRules；运行态内存不落盘。
- **注意**：凭据 refresh token 会轮换；当前运行态内存保存最新值，重启后若上游已作废旧 refresh token 需在面板更新凭据。
