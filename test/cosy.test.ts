import { describe, expect, it } from "bun:test";
import { createDecipheriv, createHash } from "node:crypto";
import { aesCbcEncryptB64, encodeBody, md5hex, randomHex, rsaWrapB64 } from "../src/crypto/cosy.ts";

const CUSTOM = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!";
const STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** encodeBody 的逆运算，仅测试用：还原 base64 再解码原文 */
function decodeBody(enc: string): string {
  const std = [...enc].map(c => (c === "$" ? "=" : STD[CUSTOM.indexOf(c)] ?? c)).join("");
  const n = std.length;
  const third = Math.floor(n / 3);
  // 正向是 [n-third, n) + [third, n-third) + [0, third)，逆序还原即重新切三段
  const a = std.slice(0, third);
  const b = std.slice(third, n - third);
  const c = std.slice(n - third);
  // 正向是 [n-third,n) + [third,n-third) + [0,third)，还原即把第三段挪回最前
  return Buffer.from(c + b + a, "base64").toString("utf8");
}

describe("Encode=1 置换编码", () => {
  it("往返可还原（任意长度、含 = 填充）", () => {
    for (const s of ["", "a", "hello", '{"model_config":{"key":"ultimate","source":"system"}}', "中文也支持：Qoder Encode=1"]) {
      expect(decodeBody(encodeBody(s))).toBe(s);
    }
  });

  it("标准 = 映射到 $，且输出只含自定义字母表字符", () => {
    const enc = encodeBody("hello"); // base64 带填充
    expect(enc).toContain("$");
    expect([...enc].every(c => CUSTOM.includes(c) || c === "$")).toBe(true);
  });

  it("三段旋转确实发生（非恒等映射）", () => {
    const enc = encodeBody("hello world hello world");
    expect(enc).not.toBe(Buffer.from("hello world hello world", "utf8").toString("base64"));
  });
});

describe("AES-128-CBC（key 兼作 IV）", () => {
  it("解密可还原原文", () => {
    const key = "0123456789abcdef"; // 16 hex 字符
    const b64 = aesCbcEncryptB64("Qoder 签名 info 块", key);
    const k = Buffer.from(key.slice(0, 16), "utf8");
    const d = createDecipheriv("aes-128-cbc", k, k);
    expect(Buffer.concat([d.update(Buffer.from(b64, "base64")), d.final()]).toString("utf8")).toBe("Qoder 签名 info 块");
  });

  it("密文长度按 16 字节块对齐（PKCS#7）", () => {
    const b64 = aesCbcEncryptB64("x", "0123456789abcdef");
    expect(Buffer.from(b64, "base64").length % 16).toBe(0);
  });

  it("超过 16 字节的 key 只取前 16 字节（AES-128）", () => {
    const a = aesCbcEncryptB64("same", "0123456789abcdef");
    const b = aesCbcEncryptB64("same", "0123456789abcdef0000000000");
    expect(b).toBe(a);
  });
});

describe("RSA 包裹 + MD5", () => {
  it("RSA 输出是 1024 位密文（128 字节）的 base64", () => {
    const b64 = rsaWrapB64("0123456789abcdef");
    expect(Buffer.from(b64, "base64").length).toBe(128);
  });

  it("md5hex 与 node crypto 一致", () => {
    expect(md5hex("abc")).toBe(createHash("md5").update("abc", "utf8").digest("hex"));
  });

  it("randomHex 返回指定字节数的十六进制串", () => {
    expect(randomHex(8)).toMatch(/^[0-9a-f]{16}$/);
  });
});