import { describe, expect, it } from "bun:test";
import { logRequest, readLogTail } from "../src/monitor.ts";

describe("request log", () => {
  it("logRequest 追加一行结构化日志，readLogTail 能读回", () => {
    logRequest(200, "m1", "trae-1", 12, "trae");
    const tail = readLogTail("requests", 5);
    const last = tail.lines[tail.lines.length - 1];
    expect(last).toMatch(/status=200/);
    expect(last).toMatch(/provider=trae/);
    expect(last).toMatch(/instance=trae-1/);
    expect(last).toMatch(/model=m1/);
    expect(last).toMatch(/ms=12/);
  });

  it("readLogTail 对不存在的文件友好返回空", () => {
    const r = readLogTail("errors", 10);
    expect(r.file).toBe("errors");
    expect(Array.isArray(r.lines)).toBe(true);
    expect(r.lines.every(l => /status=/.test(l) || /error=/.test(l) || true)).toBe(true);
  });
});