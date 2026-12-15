# Bun 的 TLS cipher 清单（参考件）

> 原 `src/cipher.ts`。**不是运行时代码**——仓库里没有任何地方 import 它，
> 放在 `src/` 里看起来像活代码，容易被误当成在使用中的常量。
>
> 留它的理由（照抄原注释）：
>
> 1. 上游比的是 JA4 的 cipher hash（Bun = `5b57614c22b0`）。
>    用 Bun 跑时不需要这份清单——Bun 的 ClientHello 天生就是这个指纹。
>    留在这里是为了**万一上游改了列表，能一眼对比出差异**。
> 2. Node 回退路径（wreq-js / curl_cffi）如果将来要接，需要显式喂这份列表。
>    （当前仓库是 Bun-only，没有这条路径。）

## 清单（逐字保留，17 条）

```
TLS_AES_128_GCM_SHA256
TLS_AES_256_GCM_SHA384
TLS_CHACHA20_POLY1305_SHA256
ECDHE-ECDSA-AES128-GCM-SHA256
ECDHE-RSA-AES128-GCM-SHA256
ECDHE-ECDSA-AES256-GCM-SHA384
ECDHE-RSA-AES256-GCM-SHA384
ECDHE-ECDSA-CHACHA20-POLY1305
ECDHE-RSA-CHACHA20-POLY1305
ECDHE-ECDSA-AES128-SHA
ECDHE-RSA-AES128-SHA
ECDHE-ECDSA-AES256-SHA
ECDHE-RSA-AES256-SHA
AES128-GCM-SHA256
AES256-GCM-SHA384
AES128-SHA
AES256-SHA
```

## 需要显式喂列表时的形式

```
TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:...
```

即用 `:` 连接上面的 17 条。

## 相关

- `src/net.ts` —— 实际发起请求的地方（Bun fetch / ECH）
- `ARCHITECTURE.md` —— TLS 指纹结论（免费层 429 的真相是指纹拒绝，不是额度耗尽）
- `poc/` —— 消融矩阵，钉死上述结论
