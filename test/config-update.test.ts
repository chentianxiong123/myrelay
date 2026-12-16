import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { updateConfigFile } from "../src/config.ts";

/**
 * config.json 的串行化「读-改-写」。
 *
 * 没有串行化时，两个请求同时改配置：各自读到同一份旧内容、各自改、各自写，
 * 后写的把先写的整个覆盖掉 —— 先写的改动静默丢失，界面上表现为
 * 「我明明改了，怎么没生效」。
 */
describe("updateConfigFile：串行化读-改-写", () => {
  let dir: string;
  let target: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "myrelay-upd-"));
    target = join(dir, "config.json");
    writeFileSync(target, JSON.stringify({ n: 0, items: [] }, null, 2));
  });

  afterEach(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it("把改动写进文件", async () => {
    await updateConfigFile((raw: any) => { raw.n = 42; }, target);
    expect(JSON.parse(readFileSync(target, "utf8")).n).toBe(42);
  });

  it("mutate 的返回值透传给调用方", async () => {
    const r = await updateConfigFile((raw: any) => { raw.n = 1; return raw.n * 2; }, target);
    expect(r).toBe(2);
  });

  it("并发写不丢改动：两个请求各自改不同字段，最终两个都在", async () => {
    // 同时发起两个写：一个改 a，一个改 b
    await Promise.all([
      updateConfigFile((raw: any) => { raw.a = 1; }, target),
      updateConfigFile((raw: any) => { raw.b = 2; }, target),
    ]);
    const out = JSON.parse(readFileSync(target, "utf8"));
    expect(out.a).toBe(1);
    expect(out.b).toBe(2);
  });

  it("并发写同一个字段：后写的赢（后发起的最后落盘）", async () => {
    await Promise.all([
      updateConfigFile((raw: any) => { raw.n = 1; }, target),
      updateConfigFile((raw: any) => { raw.n = 2; }, target),
    ]);
    expect(JSON.parse(readFileSync(target, "utf8")).n).toBe(2);
  });

  it("并发追加数组不会互相覆盖（每次都基于最新内容）", async () => {
    await Promise.all([
      updateConfigFile((raw: any) => { raw.items.push("x"); }, target),
      updateConfigFile((raw: any) => { raw.items.push("y"); }, target),
      updateConfigFile((raw: any) => { raw.items.push("z"); }, target),
    ]);
    const out = JSON.parse(readFileSync(target, "utf8"));
    expect(out.items.sort()).toEqual(["x", "y", "z"]);
  });

  it("一次写失败不影响后续写（链条不被 reject 打断）", async () => {
    await expect(
      updateConfigFile(() => { throw new Error("boom"); }, target),
    ).rejects.toThrow("boom");
    // 后续写仍能正常执行
    await updateConfigFile((raw: any) => { raw.after = true; }, target);
    expect(JSON.parse(readFileSync(target, "utf8")).after).toBe(true);
  });

  it("mutate 返回 Response = 校验没过，中止且不写盘", async () => {
    const before = readFileSync(target, "utf8");
    const resp = await updateConfigFile((raw: any) => {
      raw.touched = true;                    // 改了，但不该落盘
      return new Response("nope", { status: 404 });
    }, target);
    expect(resp).toBeInstanceOf(Response);
    expect((resp as Response).status).toBe(404);
    // 文件没被动过
    expect(readFileSync(target, "utf8")).toBe(before);
  });

  it("写失败时原文件保持原样", async () => {
    const before = readFileSync(target, "utf8");
    await expect(
      updateConfigFile(() => { throw new Error("boom"); }, target),
    ).rejects.toThrow();
    expect(readFileSync(target, "utf8")).toBe(before);
  });

  it("大量并发写全部落盘", async () => {
    const writes = Array.from({ length: 20 }, (_, i) =>
      updateConfigFile((raw: any) => { raw.items.push(i); }, target));
    await Promise.all(writes);
    const out = JSON.parse(readFileSync(target, "utf8"));
    expect(out.items.length).toBe(20);
    expect(new Set(out.items).size).toBe(20);
  });
});
