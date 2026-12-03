import { createCipheriv, createHash, publicEncrypt, constants, randomBytes } from "node:crypto";

/**
 * Qoder 的 COSY 签名原语 —— 照 trae2api-hub/trae_qoder.py 逐行移植。
 *
 * 三步，缺一不可（少一个换行、少一段，网关回"签名错误"而不是 401）：
 *   1. 每次请求生成随机 AES-128 key（16 个 hex 字符），用 AES-128-CBC 加密
 *      `info` 块，**key 兼作 IV**，PKCS#7 填充，结果 base64；
 *   2. 该 AES key 再用网关 RSA 公钥（1024 位）PKCS#1 v1.5 包裹 → `Cosy-Key` 头；
 *   3. 签名 = MD5(payload_b64 \n cosyKey \n timestamp \n body \n path)，
 *      其中 body 是 **Encode=1 置换编码之后**的字节，path 不含 query。
 */

/** 网关用来包裹 AES key 的 RSA 公钥（1024 位，SPKI base64） */
const RSA_PUBLIC_KEY_B64 =
  "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDA8iMH5c02LilrsERw9t6Pv5Nc" +
  "4k6Pz1EaDicBMpdpxKduSZu5OANqUq8er4GM95omAGIOPOh+Nx0spthYA2BqGz+l" +
  "6HRkPJ7S236FZz73In/KVuLnwI8JJ2CbuJap8kvheCCZpmAWpb/cPx/3Vr/J6I17" +
  "XcW+ML9FoCI6AOvOzwIDAQAB";

/** Encode=1 置换字母表（与标准 base64 位置一一对应） */
const CUSTOM_ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!";
const STD_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Encode=1 请求体置换：
 *   base64 → 末三分之一提到最前（三段旋转）→ 逐字符按置换表替换。
 * 标准 `=` 在自定义表里没有对应位，单独映射到 `$`。
 */
export function encodeBody(plain: string): string {
  const std = Buffer.from(plain, "utf8").toString("base64");
  const third = Math.floor(std.length / 3);
  const rotated = std.slice(std.length - third) + std.slice(third, std.length - third) + std.slice(0, third);
  let out = "";
  for (const ch of rotated) {
    if (ch === "=") { out += "$"; continue; }
    const i = STD_ALPHABET.indexOf(ch);
    out += i === -1 ? ch : CUSTOM_ALPHABET[i];
  }
  return out;
}

/** AES-128-CBC，key 兼作 IV，PKCS#7，返回 base64 */
export function aesCbcEncryptB64(plain: string, key: string): string {
  const k = Buffer.from(key.slice(0, 16), "utf8");
  const cipher = createCipheriv("aes-128-cbc", k, k);
  return Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("base64");
}

/** RSA PKCS#1 v1.5 包裹，返回 base64（即 `Cosy-Key` 头的值） */
export function rsaWrapB64(plain: string): string {
  const pem =
    "-----BEGIN PUBLIC KEY-----\n" +
    RSA_PUBLIC_KEY_B64.match(/.{1,64}/g)!.join("\n") +
    "\n-----END PUBLIC KEY-----\n";
  return publicEncrypt({ key: pem, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(plain, "utf8")).toString("base64");
}

export const md5hex = (s: string | Uint8Array): string =>
  createHash("md5").update(s).digest("hex");

/** 16 位 hex 随机串（Qoder 每次请求的 AES key / Cursor 的会话 id 用） */
export const randomHex = (n: number): string => randomBytes(n).toString("hex");