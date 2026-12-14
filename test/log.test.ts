import { describe, expect, it } from "bun:test";
import { logRequest, logSystem, readLogTail, configureLogLevel } from "../src/monitor.ts";

/** 读取 requests.log 的全部行数（测试用大 lines 拿全量） */
const reqLines = (): string[] => readLogTail("requests", 100000).lines;
const sysLines = (): string[] => readLogTail("system", 100000).lines;

describe("日志等级阈值", () => {
  it("warn 等级：2xx 不落盘，4xx/5xx 落盘", () => {
    configureLogLevel("warn");
    const before = reqLines().length;
    logRequest(200, "m-ok", "i", 1, "p");
    logRequest(429, "m-warn", "i", 2, "p");
    logRequest(500, "m-err", "i", 3, "p");
    const added = reqLines().slice(before);
    expect(added.length).toBe(2);
    expect(added.some(l => /status=429/.test(l))).toBe(true);
    expect(added.some(l => /status=500/.test(l))).toBe(true);
    expect(added.some(l => /status=200/.test(l))).toBe(false);
    configureLogLevel("warn");
  });

  it("info 等级：2xx 也落盘", () => {
    configureLogLevel("info");
    const before = reqLines().length;
    logRequest(200, "m-ok-info", "i", 1, "p");
    const added = reqLines().slice(before);
    expect(added.length).toBe(1);
    expect(added[0]).toMatch(/status=200/);
    expect(added[0]).toMatch(/level=info/);
    configureLogLevel("warn");
  });

  it("error 等级：只有 5xx 落盘，4xx/2xx 都不落", () => {
    configureLogLevel("error");
    const before = reqLines().length;
    logRequest(200, "m-ok-e", "i", 1, "p");
    logRequest(429, "m-warn-e", "i", 2, "p");
    logRequest(502, "m-err-e", "i", 3, "p");
    const added = reqLines().slice(before);
    expect(added.length).toBe(1);
    expect(added[0]).toMatch(/status=502/);
    configureLogLevel("warn");
  });

  it("off 等级：什么都不落盘", () => {
    configureLogLevel("off");
    const before = reqLines().length;
    logRequest(200, "m-off", "i", 1, "p");
    logRequest(500, "m-off2", "i", 2, "p");
    expect(reqLines().length).toBe(before);
    configureLogLevel("warn");
  });
});

describe("readLogTail 按文件读取", () => {
  it("system 与 requests 读的是不同文件", () => {
    configureLogLevel("info");
    logSystem("test_marker_event", "marker-detail");
    const sys = sysLines();
    const req = reqLines();
    expect(sys.some(l => l.includes("test_marker_event"))).toBe(true);
    expect(req.some(l => l.includes("test_marker_event"))).toBe(false);
    configureLogLevel("warn");
  });

  it("读 system 时不会带出请求日志的行", () => {
    configureLogLevel("info");
    logRequest(200, "marker-model-only-in-requests", "i", 1, "p");
    expect(sysLines().some(l => l.includes("marker-model-only-in-requests"))).toBe(false);
    expect(reqLines().some(l => l.includes("marker-model-only-in-requests"))).toBe(true);
    configureLogLevel("warn");
  });
});

describe("日志脱敏落盘", () => {
  it("错误文本里的密钥不会写进 requests.log", () => {
    configureLogLevel("warn");
    const secret = "sk-ZZtestZZsecretZZ0123456789";
    const before = reqLines().length;
    logRequest(500, "m-secret", "i", 1, "p", undefined, `upstream said ${secret} nope`);
    const added = reqLines().slice(before);
    expect(added.length).toBe(1);
    expect(added[0]).not.toContain(secret);
    expect(added[0]).toContain("***");
    configureLogLevel("warn");
  });

  it("系统日志里的密钥也不会写进 system.log", () => {
    configureLogLevel("debug");
    const secret = "sk-ZZtestZZsystemZZ0123456789";
    logSystem("secret_marker", `key=${secret}`);
    const added = sysLines().filter(l => l.includes("secret_marker"));
    expect(added.length).toBeGreaterThan(0);
    expect(added.some(l => l.includes(secret))).toBe(false);
    configureLogLevel("warn");
  });
});
