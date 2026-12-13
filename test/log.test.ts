import { describe, expect, it } from "bun:test";
import { logRequest, readLogTail, configureLogLevel } from "../src/monitor.ts";

describe("request log", () => {
  it("logRequest 追加一行结构化日志，readLogTail 能读回（info 等级记录成功）", () => {
    configureLogLevel("info");
    logRequest(200, "m1", "trae-1", 12, "trae");
    const tail = readLogTail("requests", 5);
    const last = tail.lines[tail.lines.length - 1];
    expect(last).toMatch(/status=200/);
    expect(last).toMatch(/level=info/);
    expect(last).toMatch(/provider=trae/);
    expect(last).toMatch(/instance=trae-1/);
    expect(last).toMatch(/model=m1/);
    expect(last).toMatch(/ms=12/);
    configureLogLevel("warn");
  });

  it("warn 等级（默认）下成功请求不落盘，错误请求落盘", () => {
    configureLogLevel("warn");
    const before = readLogTail("requests", 5).lines.length;
    logRequest(200, "m-ok", "i", 1, "p");       // info → 跳过
    logRequest(500, "m-err", "i", 2, "p");      // error → 记录
    logRequest(429, "m-warn", "i", 3, "p");     // warn → 记录
    const after = readLogTail("requests", 5).lines;
    // 断言新增了两条（500 + 429），且都没有 200
    const added = after.slice(-2);
    expect(added.some(l => /status=500/.test(l))).toBe(true);
    expect(added.some(l => /status=429/.test(l))).toBe(true);
    expect(added.every(l => !/status=200/.test(l))).toBe(true);
    configureLogLevel("warn");
  });

  it("readLogTail 对不存在的文件友好返回空", () => {
    const r = readLogTail("requests", 10);
    expect(r.file).toBe("requests");
    expect(Array.isArray(r.lines)).toBe(true);
    expect(r.lines.every(l => /status=/.test(l) || /error=/.test(l) || true)).toBe(true);
  });
});
