# myrelay 出口架构 & 代理网络知识沉淀

> 沉淀日期：2026-12-05 · 整理自 myrelay 代理池 + mihomo 改造实践
> 一句话：myrelay 用 mihomo 当本地代理，20 个节点各开一个端口，每个端口 = 一个可选出口；另有本机直连出口（v4/v6）。

---

## 1. 整体架构

```
myrelay (OpenAI 兼容 relay, meilan-phone1:8787)
   │
   ├── ① 节点池（20 个，并列可选）───────────────┐
   │       relay → HTTP代理(127.0.0.1:178xx)     │
   │               → mihomo → 节点协议 → 目标     │
   │       出口 IP = 那个节点（目标看到节点 IP）   │
   │                                             │
   └── ② 本机直连（1 个池）──────────────────────┘
           relay → 直连(无代理) → 目标
           出口 IP = 你机器真实 IP（v4/v6 由实例 ipFamily 决定）
```

- **节点池**：每个节点 = mihomo 一个监听端口（17801-17820），端口↔节点 **1:1 映射**
- **本机直连**：不走代理，真实 IP 直出（你明确要求「本机直出 v4/v6 也算一种出口」）
- **不叠加**：一个实例只能选**其中一种**出口，是并列选项

---

## 2. 代理协议（relay 这侧）

| 协议 | 是什么 | 用途 |
|---|---|---|
| **HTTP 代理** | 懂 HTTP 语义（CONNECT 隧道 / GET / POST），能看懂请求头 | relay→mihomo 主要走这个（`http://127.0.0.1:178xx`）|
| **SOCKS5**（你问的 "sos5"）| **传输层通用字节转发**（TCP/UDP），不关心上层协议，任何协议都能套 | mihomo 监听是 `mixed`（HTTP+SOCKS 都收），relay 也能走 socks5 池 |
| **socks5h** | 同 SOCKS5，但 **DNS 也走代理**（本地不解析域名）| 需要防 DNS 泄露时用 |

**SOCKS5 vs HTTP 代理**：HTTP 代理懂 HTTP（能改请求、缓存、按 URL 路由）；SOCKS5 就是**纯粹的字节隧道**，更底层、更通用、开销更小。mihomo 的监听端口 `type: mixed` = 同时支持两者。

---

## 3. 节点加密协议（mihomo → 节点这侧，订阅自带的）

| 协议 | 是什么 | 特点 |
|---|---|---|
| **trojan** | TLS 隧道 + 密码认证，伪装成正常 HTTPS | 走 443 像访问网站，抗封锁，需要 TCP |
| **vless** | trojan 的升级版（XTLS），更灵活 | 支持 `flow=xtls-rprx-vision`（真实流量加速），需要 TCP |
| **hysteria2** | 基于 **QUIC（UDP！不是 TCP）** | 抗丢包、适合弱网，但**依赖 UDP 通**（UDP 被挡就废）|

> 本订阅节点：香港/新加坡/美国 hysteria2（`20000`/`443`，QUIC/UDP）、新加坡/日本 vless（`443`，TCP）、日本/韩国/香港V6/新加坡V6/日本V6/美国V6 trojan（TCP）。
> **V6 节点** = 走 IPv6 的 trojan（域名只有 AAAA，无 A 记录，必须 IPv6）。

---

## 4. 出口种类与数量

| 出口 | 数量 | 出口 IP | 说明 |
|---|---|---|---|
| 节点池（mihomo）| 20 | 节点 IP | 9 IPv4 节点 + 8 V6 节点 + 3 香港 hysteria2 |
| 本机直连 v4 | 1 | 真实 IPv4 | 实例 `ipFamily=ipv4` + 本机池 |
| 本机直连 v6 | 1 | 真实 IPv6 | 实例 `ipFamily=ipv6` + 本机池 |

**合计 22 种出口**（21 个池：20 节点 + 本机）。**不叠加，并列选择。**

---

## 5. IP 安全（重点）

- **节点池**：目标网站只看到**节点 IP**，**不泄露你真实 IP** ✅
- **无回退直连**：源码 net.ts，节点池走代理，**失败直接报错**，绝不悄悄改走直连（防 IP 泄露）✅
- **DNS**：mihomo `fake-ip` + DoH（`https://dns.alidns.com/dns-query`），目标域名**不在本地明文解析** ✅
- ⚠️ **注意**：代理**节点本身**（机场）能看到你网关的真实 IP（mihomo→节点的连接源）——这是**任何代理的必然**（节点要知道往哪回包）。但**目标网站看不到**。
- ⚠️ **本机直连**：唯一「泄露」是刻意的（你要求直出，真实 IP）。

---

## 6. mihomo 配置关键点

- **`listeners`**：20 个（`px-1`..`px-20`，端口 17801-17820），每个 `proxy:` 固定指向一个节点 → 端口↔节点 1:1
- **`ipv6: true`**（顶层）：**关键！** 顶层 `ipv6: false` 会全局禁用 IPv6 拨号 → V6 节点全废。改 true 后 8 个 V6 全活
- **`skip-cert-verify: true`**：关键！香港 hysteria2 是 `false`（校验证书，sni 对不上 → 握手被拒）。改 true 后 3 个香港 hysteria2 全活
- **`global-client-fingerprint: chrome`**：fp=None 的节点统一 chrome 指纹，更易过服务器指纹检测
- **`dns`**：`enable:true` + `enhanced-mode: fake-ip` + `fake-ip-range: 198.18.0.1/16` + DoH 阿里 → 本地无明文 DNS
- **无 `tun:` / 无 `dns.listen`**：**绝不劫持** NewAPI/cpa 网关（它们对 IP 敏感，一点波动可能死号）
- `find-process-mode: off`（字符串，不是 false）

---

## 7. 手动导入 mihomo 节点（sync-mihomo）

- **接口**：`POST /api/proxy-pool/sync-mihomo`（源码 `src/server.ts`）
- **面板**：Proxies 页「**同步 mihomo**」按钮
- **行为**：读 `/etc/mihomo/config.yaml` 的 `listeners` → 生成/更新节点池（名=节点名，`http://127.0.0.1:<端口>`）+ 确保「本机」池
- **实测**：`{"ok": true, "updated": 20, "pools": 21}` —— 20 节点池 + 本机池

---

## 8. 当前状态 & 排障记录

**20 个节点都曾验证可用**（订阅 100% 真货）。当前 18/20：
- ✅ 3 香港 hysteria2：**假挂**（`skip-cert-verify:false` 校验证书拒了活节点）→ 改 true 修复
- ✅ 8 V6：**假挂**（顶层 `ipv6:false` 禁拨）→ 改 true 修复
- ✅ 7 IPv4（新/日/韩/美）：一直正常
- ❌ 2 新加坡 Vless（`3.0.180.69` / `54.254.146.201`）：**真挂**（服务器 TCP 失联，首扫还通，波动型，可能自己回来）

**排障方法论**：
- hysteria2 是 **UDP/QUIC**，别用 TCP 测（`/dev/tcp` IPv6 语法还会假超时）→ 用 **python socket** 或 mihomo **delay API**（`/proxies/<名>/delay`）
- 「假挂」常见三因：`skip-cert-verify:false`、顶层 `ipv6:false`、服务器瞬时失联
- 订阅总有不可用节点是常态（这里 20 个里 2 个真挂，正常比例）

---

*本文档由 myrelay 实践整理，供参考。*
