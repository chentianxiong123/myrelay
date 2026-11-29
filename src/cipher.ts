/**
 * Bun 的 17 个 cipher，逐字保留。
 *
 * 上游比 JA4 的 cipher hash（Bun = 5b57614c22b0）。
 * 用 Bun 跑时不需要它——Bun 的 ClientHello 天生就是这个指纹。
 * 留在这里是为了：
 *   1. 万一上游改了列表，能一眼对比出差异
 *   2. Node 回退路径（wreq-js / curl_cffi）需要显式喂这份列表
 */
export const BUN_CIPHERS: string[] = [
  "TLS_AES_128_GCM_SHA256",
  "TLS_AES_256_GCM_SHA384",
  "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-SHA",
  "ECDHE-RSA-AES128-SHA",
  "ECDHE-ECDSA-AES256-SHA",
  "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256",
  "AES256-GCM-SHA384",
  "AES128-SHA",
  "AES256-SHA",
];

/** curl_cffi / wreq-js 需要的 ":" 分隔形式。 */
export const BUN_CIPHER_LIST = BUN_CIPHERS.join(":");