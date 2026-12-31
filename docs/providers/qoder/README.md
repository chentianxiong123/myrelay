# 上游渠道：`qoder`

> 实现类型：`qoder` · 配置文件：`config.json` → `templates.qoder` / `instances[*].template="qoder"`

## 概览

- 实现源码：`src/providers/qoder.ts（+ qoder-growth.ts、src/protocols/qoder.ts、src/crypto/cosy.ts）`
- 上游地址：`https://api3.qoder.sh`
- 额度层级：`free`
- 本地实例数：1（启用 0）
- 申请密钥：https://qoder.sh

## 模型

```
ultimate
auto
performance
efficient
lite
```

## 凭证字段

| 字段 | 标签 | 必填 | 密钥 | 说明 |
|---|---|---|---|---|
| `apiKey` | Device Token / PAT | 是 | 是 | 点「浏览器登录」用设备码拿 dt- token（免客户端）；PAT（pt-）也可直接粘 |
| `realm` | 区域 | — | — | 两套账号不通用：国内 qoder.com.cn / 国际 qoder.com options=[{"value": "cn", "label": "国内版"}, {"value": "global", "label": "国际版"}] |

## 面板动作（actions）

- `growth`：刷新成长中心（group=签到）
- `checkin_status`：签到状态（group=签到）
- `checkin`：每日签到领积分（group=签到，mutating=true）
- `quota`：额度（套餐/积分）（group=积分）
- `userinfo`：账号信息（group=账号）
- `plan`：套餐（group=账号）
- `campaigns`：活动列表（group=任务）
- `claim`：领取指定活动（group=任务，mutating=true）
- `verify_claim`：核验活动归属（group=任务）
- `credits_summary`：积分消耗汇总（group=积分）
- `credits_heatmap`：积分热力图（group=积分）
- `pro_eligibility`：Pro 福利包资格（group=积分）
- `pro_claim`：领取 Pro 福利包(+1800)（group=积分，mutating=true）

## 上游特性

### 上游特性（Qoder 原生协议，源码级对接）

- 端点：`POST {base}/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1`；国内 `https://gateway.qoder.com.cn` / 国际 `https://api1.qoder.sh`（实例 `realm`）。
- 三条硬约束：
  1. 模型放 `model_config.key`，**无顶层 model 字段**；
  2. **绝不能发 `business` 块**（上游回 1210 API 调用参数有误）；
  3. body 先过 `Encode=1` 置换编码，签名覆盖**编码后的字节**。
- 认证：COSY 三段 `Bearer COSY.<payload_b64>.<md5>`；每次随机 AES-128 key/IV 加密 info 块，再用网关 RSA 公钥包裹。`cosy:false` 可退回 PAT 直接 Bearer 的旧基础版。
- 固定指纹常量：COSY_VERSION 1.1.38、CLIENT_TYPE 5、MACHINE_TYPE 5、LOGIN_VERSION v2、MACHINE_OS x86_64_linux。
- 模型：ultimate / auto / performance / efficient / lite。
- OAuth：设备码 + PKCE（`qoder.com.cn/device/selectAccounts` + `openapi.qoder.com.cn/api/v1/deviceToken/poll`；国际对应 `qoder.com` / `openapi.qoder.sh`）；`dt-` token 或 `pt-` PAT 均可。
- 成长/签到：`qoder-growth.ts` 支持 growth/userinfo/plan/quota/campaigns/checkin_status/checkin/claim/verify_claim/credits_summary/credits_heatmap/pro_eligibility/pro_claim；签到路径不需要 COSY 签名。国内/国际账号不通用。

## 通用网关行为

- 请求路由：模型名 `{template}/{model}` 或裸模型名（若模板声明该模型）。
- 出口：实例 `exit`（单出口）/ `proxyPool`（池）/ 内联 `proxy`；支持 HTTP/SOCKS5/ECH、`ipFamily`、`noProxy`。
- 冷却归因：传输失败 → `exitHealth`；HTTP 错误/429 → `cooldownRules` + 上游 `retry-after` 真实冷却 `(实例,出口)` 或实例级；额度统计见 `quotaRules` / `/api/quota/table`。
- 运行态（健康/冷却/额度）只留内存不落盘；myrelay 不修改 mihomo 配置。
