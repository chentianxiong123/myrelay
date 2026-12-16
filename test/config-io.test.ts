import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeConfigFile } from "../src/config.ts";

/**
 * config.json 的原子写。
 *
 * 改造前各处直接 writeFileSync(cfgPath, JSON.stringify(raw, null, 2))：
 * writeFileSync 会先截断目标文件再写内容，中途进程被杀或磁盘写满，
 * config.json 就停在半截 JSON 上 —— 而这个文件存着全部密钥与实例配置。
 *
 * 现在改成「写同目录临时文件 + rename 覆盖」。rename 在同一文件系统内是原子的，
 * 读者要么看到旧的完整文件，要么看到新的完整文件。
 */
describe("writeConfigFile：原子写 config.json", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "myrelay-cfg-"));
  });

  afterEach(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it("写出的内容与直接 JSON.stringify(raw, null, 2) 一致（格式不变）", () => {
    const target = join(dir, "config.json");
    const raw = { port: 8787, nested: { a: 1, list: [1, 2, 3] }, chinese: "密钥" };
    writeConfigFile(raw, target);
    expect(readFileSync(target, "utf8")).toBe(JSON.stringify(raw, null, 2));
  });

  it("写完后不留临时文件", () => {
    const target = join(dir, "config.json");
    writeConfigFile({ a: 1 }, target);
    const leftovers = readdirSync(dir).filter(f => f.includes(".tmp-"));
    expect(leftovers).toEqual([]);
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });

  it("覆盖已有文件时内容完整替换", () => {
    const target = join(dir, "config.json");
    writeConfigFile({ old: true, big: "x".repeat(10000) }, target);
    writeConfigFile({ new: true }, target);
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ new: true });
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });

  it("目标路径不可写时抛异常，且不留临时文件", () => {
    // 目标是目录里的不存在路径 → writeFileSync 会失败（ENOENT）
    const target = join(dir, "no-such-dir", "config.json");
    expect(() => writeConfigFile({ a: 1 }, target)).toThrow();
    // 临时文件应该已被清理（不留垃圾）
    const leftovers = readdirSync(dir).filter(f => f.includes(".tmp-"));
    expect(leftovers).toEqual([]);
  });

  it("连续两次写不会互相覆盖（临时文件名不撞）", () => {
    const target = join(dir, "config.json");
    writeConfigFile({ n: 1 }, target);
    writeConfigFile({ n: 2 }, target);
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ n: 2 });
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });

  it("原文件在写失败时保持原样（原子性的核心）", () => {
    const target = join(dir, "config.json");
    writeConfigFile({ good: true }, target);
    const before = readFileSync(target, "utf8");
    // BigInt 不能被 JSON.stringify 序列化 → 写入前就抛错
    // （不用循环引用：Bun 构造循环结构的错误消息要十几秒，太慢）
    expect(() => writeConfigFile({ big: 1n }, target)).toThrow();
    // 原文件没被动过
    expect(readFileSync(target, "utf8")).toBe(before);
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });

  it("写的是纯 JSON，不带 JS 特有结构", () => {
    const target = join(dir, "config.json");
    writeConfigFile({ d: new Date("2026-01-01T00:00:00Z"), n: null, u: undefined }, target);
    const parsed = JSON.parse(readFileSync(target, "utf8"));
    expect(parsed.d).toBe("2026-01-01T00:00:00.000Z");
    expect(parsed.n).toBeNull();
    expect("u" in parsed).toBe(false);
  });
});
