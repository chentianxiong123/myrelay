import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "../src/config.ts";
import {
  logRequest,
  logSystem,
  readLogTail,
  readLogByDate,
  configureLogLevel,
  clearLogs,
  clearLogsBefore,
  setLogPath,
} from "../src/monitor.ts";

/** 测试用的临时日志目录：绝不能碰生产 logs/ */
const TMP_DIR = "logs/.test-tmp";
const tmpPath = (): string => join(projectRoot(), TMP_DIR);

const reqLines = (): string[] => readLogTail("requests", 100000).lines;
const sysLines = (): string[] => readLogTail("system", 100000).lines;

/**
 * 轮转：requests.log 与 system.log 都该在 5MB 处滚成 .1。
 * 以前只有 requests.log 有这段逻辑，system.log 无限增长（debug 档 + 429 风暴下迟早撑爆盘）。
 */
describe("日志轮转（两个文件都轮）", () => {
  beforeEach(() => {
    setLogPath(TMP_DIR);
    mkdirSync(tmpPath(), { recursive: true });
  });
  afterEach(() => { setLogPath(process.env.MYRELAY_TEST_LOG_DIR || ""); rmSync(tmpPath(), { recursive: true, force: true }); configureLogLevel("warn"); });

  const big = "x".repeat(5 * 1024 * 1024 + 10);

  it("system.log 超 5MB → 滚成 .1，新行写进新文件", () => {
    configureLogLevel("info");
    writeFileSync(join(tmpPath(), "system.log"), big);
    logSystem("after_rotate", "应该写进新文件");
    expect(existsSync(join(tmpPath(), "system.log.1"))).toBe(true);
    expect(readFileSync(join(tmpPath(), "system.log"), "utf8")).toContain("after_rotate");
  });

  it("requests.log 超 5MB → 同样滚成 .1", () => {
    configureLogLevel("info");
    writeFileSync(join(tmpPath(), "requests.log"), big);
    logRequest(200, "m", "i", 1, "p");
    expect(existsSync(join(tmpPath(), "requests.log.1"))).toBe(true);
    expect(readFileSync(join(tmpPath(), "requests.log"), "utf8")).toContain("status=200");
  });
});

/**
 * endpoint 字段：一个中转同时说 OpenAI / Anthropic / Responses 三套协议，
 * 日志里没有 path 就分不清「这条 200 是哪个端点打来的」。
 */
describe("请求日志带端点 path", () => {
  beforeEach(() => {
    setLogPath(TMP_DIR);
    mkdirSync(tmpPath(), { recursive: true });
    writeFileSync(join(tmpPath(), "requests.log"), "");
    writeFileSync(join(tmpPath(), "system.log"), "");
  });
  afterEach(() => { setLogPath(process.env.MYRELAY_TEST_LOG_DIR || ""); rmSync(tmpPath(), { recursive: true, force: true }); configureLogLevel("warn"); });

  it("传了 path 就写进日志行", () => {
    configureLogLevel("info");
    logRequest(200, "m", "i", 12, "p", "s", undefined, undefined, "/v1/messages");
    const line = reqLines()[0];
    expect(line).toContain("path=/v1/messages");
    expect(line).toMatch(/level=info path=\/v1\/messages status=200/);
  });

  it("debug 的请求体行也带同一个 path", () => {
    configureLogLevel("debug");
    logRequest(200, "m", "i", 12, "p", "s", undefined, { a: 1 }, "/v1/responses");
    const lines = reqLines();
    expect(lines.length).toBe(2);
    expect(lines[1]).toMatch(/level=debug path=\/v1\/responses/);
  });

  it("没传 path（旧调用方）不写出空字段", () => {
    configureLogLevel("info");
    logRequest(200, "m", "i", 12, "p");
    expect(reqLines()[0]).not.toContain("path=");
  });
});

describe("日志等级阈值", () => {
  beforeEach(() => {
    setLogPath(TMP_DIR);
    mkdirSync(tmpPath(), { recursive: true });
    writeFileSync(join(tmpPath(), "requests.log"), "");
    writeFileSync(join(tmpPath(), "system.log"), "");
  });
  afterEach(() => { setLogPath(process.env.MYRELAY_TEST_LOG_DIR || ""); rmSync(tmpPath(), { recursive: true, force: true }); configureLogLevel("warn"); });

  it("warn 等级：2xx 不落盘，4xx/5xx 落盘", () => {
    configureLogLevel("warn");
    logRequest(200, "m-ok", "i", 1, "p");
    logRequest(429, "m-warn", "i", 2, "p");
    logRequest(500, "m-err", "i", 3, "p");
    const added = reqLines();
    expect(added.length).toBe(2);
    expect(added.some(l => /status=429/.test(l))).toBe(true);
    expect(added.some(l => /status=500/.test(l))).toBe(true);
    expect(added.some(l => /status=200/.test(l))).toBe(false);
  });

  it("info 等级：2xx 也落盘", () => {
    configureLogLevel("info");
    logRequest(200, "m-ok-info", "i", 1, "p");
    const added = reqLines();
    expect(added.length).toBe(1);
    expect(added[0]).toMatch(/status=200/);
    expect(added[0]).toMatch(/level=info/);
  });

  it("error 等级：只有 5xx 落盘，4xx/2xx 都不落", () => {
    configureLogLevel("error");
    logRequest(200, "m-ok-e", "i", 1, "p");
    logRequest(429, "m-warn-e", "i", 2, "p");
    logRequest(502, "m-err-e", "i", 3, "p");
    const added = reqLines();
    expect(added.length).toBe(1);
    expect(added[0]).toMatch(/status=502/);
  });

  it("off 等级：什么都不落盘", () => {
    configureLogLevel("off");
    logRequest(200, "m-off", "i", 1, "p");
    logRequest(500, "m-off2", "i", 2, "p");
    expect(reqLines().length).toBe(0);
  });
});

describe("日志等级分明", () => {
  beforeEach(() => {
    setLogPath(TMP_DIR);
    mkdirSync(tmpPath(), { recursive: true });
    writeFileSync(join(tmpPath(), "requests.log"), "");
    writeFileSync(join(tmpPath(), "system.log"), "");
  });
  afterEach(() => { setLogPath(process.env.MYRELAY_TEST_LOG_DIR || ""); rmSync(tmpPath(), { recursive: true, force: true }); configureLogLevel("warn"); });

  it("system.log 四档标签互不相同，且不再出现 [SYSTEM]", () => {
    configureLogLevel("debug");
    logSystem("ev_info", "d", "info");
    logSystem("ev_warn", "d", "warn");
    logSystem("ev_error", "d", "error");
    logSystem("ev_debug", "d", "debug");
    const sys = sysLines();
    expect(sys.some((l) => l.includes("[INFO]") && l.includes("ev_info"))).toBe(true);
    expect(sys.some((l) => l.includes("[WARN]") && l.includes("ev_warn"))).toBe(true);
    expect(sys.some((l) => l.includes("[ERROR]") && l.includes("ev_error"))).toBe(true);
    expect(sys.some((l) => l.includes("[DEBUG]") && l.includes("ev_debug"))).toBe(true);
    expect(sys.some((l) => l.includes("[SYSTEM]"))).toBe(false);
  });

  it("system.log 在 off 等级下不落盘", () => {
    configureLogLevel("off");
    logSystem("ev_off");
    expect(sysLines().length).toBe(0);
  });

  it("debug 等级：请求体写成独立的 level=debug 行", () => {
    configureLogLevel("debug");
    logRequest(200, "m-body", "i", 5, "p", undefined, undefined, { hello: "world" });
    const added = reqLines();
    expect(added.length).toBe(2);
    const main = added.find((l) => /level=info/.test(l));
    expect(main).toBeDefined();
    expect(main!).not.toContain("body=");
    const dbg = added.find((l) => /level=debug/.test(l));
    expect(dbg).toBeDefined();
    expect(dbg!).toContain("hello");
  });

  it("非 debug 等级不写 level=debug 行", () => {
    configureLogLevel("info");
    logRequest(200, "m-nobody", "i", 5, "p", undefined, undefined, { hello: "world" });
    const added = reqLines();
    expect(added.length).toBe(1);
    expect(added.some((l) => /level=debug/.test(l))).toBe(false);
  });
});

describe("readLogTail 按文件读取", () => {
  beforeEach(() => {
    setLogPath(TMP_DIR);
    mkdirSync(tmpPath(), { recursive: true });
    writeFileSync(join(tmpPath(), "requests.log"), "");
    writeFileSync(join(tmpPath(), "system.log"), "");
  });
  afterEach(() => { setLogPath(process.env.MYRELAY_TEST_LOG_DIR || ""); rmSync(tmpPath(), { recursive: true, force: true }); configureLogLevel("warn"); });

  it("system 与 requests 读的是不同文件", () => {
    configureLogLevel("info");
    logSystem("test_marker_event", "marker-detail");
    expect(sysLines().some(l => l.includes("test_marker_event"))).toBe(true);
    expect(reqLines().some(l => l.includes("test_marker_event"))).toBe(false);
  });

  it("读 system 时不会带出请求日志的行", () => {
    configureLogLevel("info");
    logRequest(200, "marker-model-only-in-requests", "i", 1, "p");
    expect(sysLines().some(l => l.includes("marker-model-only-in-requests"))).toBe(false);
    expect(reqLines().some(l => l.includes("marker-model-only-in-requests"))).toBe(true);
  });
});

describe("日志脱敏落盘", () => {
  beforeEach(() => {
    setLogPath(TMP_DIR);
    mkdirSync(tmpPath(), { recursive: true });
    writeFileSync(join(tmpPath(), "requests.log"), "");
    writeFileSync(join(tmpPath(), "system.log"), "");
  });
  afterEach(() => { setLogPath(process.env.MYRELAY_TEST_LOG_DIR || ""); rmSync(tmpPath(), { recursive: true, force: true }); configureLogLevel("warn"); });

  it("错误文本里的密钥不会写进 requests.log", () => {
    configureLogLevel("warn");
    const secret = "sk-ZZtestZZsecretZZ0123456789";
    logRequest(500, "m-secret", "i", 1, "p", undefined, `upstream said ${secret} nope`);
    const added = reqLines();
    expect(added.length).toBe(1);
    expect(added[0]).not.toContain(secret);
    expect(added[0]).toContain("***");
  });

  it("系统日志里的密钥也不会写进 system.log", () => {
    configureLogLevel("debug");
    const secret = "sk-ZZtestZZsystemZZ0123456789";
    logSystem("secret_marker", `key=${secret}`);
    const added = sysLines().filter(l => l.includes("secret_marker"));
    expect(added.length).toBeGreaterThan(0);
    expect(added.some(l => l.includes(secret))).toBe(false);
  });
});

describe("清空日志按类型隔离（面板清空按钮）", () => {
  beforeEach(() => {
    setLogPath(TMP_DIR);
    mkdirSync(tmpPath(), { recursive: true });
    const ts = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(join(tmpPath(), "requests.log"),
      `${ts} level=info status=200 provider=p instance=i model=REQ_MARKER_1 ms=1 session=-\n` +
      `${ts} level=info status=200 provider=p instance=i model=REQ_MARKER_2 ms=1 session=-\n`);
    writeFileSync(join(tmpPath(), "system.log"),
      `${ts} [SYSTEM] SYS_MARKER_1 event\n` +
      `${ts} [SYSTEM] SYS_MARKER_2 event\n`);
  });
  afterEach(() => { setLogPath(process.env.MYRELAY_TEST_LOG_DIR || ""); rmSync(tmpPath(), { recursive: true, force: true }); });

  it("clearLogs('system') 只清系统日志，请求日志不受影响", () => {
    const r = clearLogs("system");
    expect(r.cleared.length).toBe(1);
    expect(r.cleared[0]).toContain("system.log");
    expect(sysLines().length).toBe(0);
    expect(reqLines().length).toBe(2);
  });

  it("clearLogs('requests') 只清请求日志，系统日志不受影响", () => {
    const r = clearLogs("requests");
    expect(r.cleared.length).toBe(1);
    expect(r.cleared[0]).toContain("requests.log");
    expect(reqLines().length).toBe(0);
    expect(sysLines().length).toBe(2);
  });

  it("clearLogsBefore(…, 'system') 只动系统日志", () => {
    const r = clearLogsBefore(Date.now() + 60_000, "system");
    expect(r.kept).toBe(0);
    expect(r.cleared.length).toBeGreaterThan(0);
    expect(sysLines().length).toBe(0);
    expect(reqLines().length).toBe(2);
  });

  it("clearLogsBefore(…, 'requests') 只动请求日志", () => {
    const r = clearLogsBefore(Date.now() + 60_000, "requests");
    expect(r.kept).toBe(0);
    expect(r.cleared.length).toBeGreaterThan(0);
    expect(reqLines().length).toBe(0);
    expect(sysLines().length).toBe(2);
  });
});

describe("日志时间戳解析（按时间清空 / 日期筛选）", () => {
  const iso = (ms: number): string => new Date(ms).toISOString();

  beforeEach(() => {
    setLogPath(TMP_DIR);
    mkdirSync(tmpPath(), { recursive: true });
    const old = iso(Date.now() - 7200_000);
    const recent = iso(Date.now() - 60_000);
    writeFileSync(join(tmpPath(), "requests.log"),
      `${old} level=info status=200 provider=p instance=i model=OLD_REQ ms=1 session=-\n` +
      `${recent} level=info status=200 provider=p instance=i model=NEW_REQ ms=1 session=-\n`);
    writeFileSync(join(tmpPath(), "system.log"),
      `${old} [SYSTEM] OLD_SYS event\n` +
      `${recent} [SYSTEM] NEW_SYS event\n`);
  });
  afterEach(() => { setLogPath(process.env.MYRELAY_TEST_LOG_DIR || ""); rmSync(tmpPath(), { recursive: true, force: true }); });

  it("按时间清空：老的行真的被删掉，新的留下", () => {
    const r = clearLogsBefore(Date.now() - 3600_000, "system");
    expect(r.kept).toBe(1);
    expect(r.cleared.length).toBeGreaterThan(0);
    const sys = sysLines();
    expect(sys.some(l => l.includes("OLD_SYS"))).toBe(false);
    expect(sys.some(l => l.includes("NEW_SYS"))).toBe(true);
  });

  it("按时间清空不会误伤另一个文件", () => {
    clearLogsBefore(Date.now() - 3600_000, "system");
    const req = reqLines();
    expect(req.some(l => l.includes("OLD_REQ"))).toBe(true);
    expect(req.some(l => l.includes("NEW_REQ"))).toBe(true);
  });

  it("日期筛选：只返回区间内的行", () => {
    const lines = readLogByDate("system", Date.now() - 3600_000, Date.now() + 60_000);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("NEW_SYS");
  });

  it("日期筛选：区间外返回空（旧代码永远返回空）", () => {
    const lines = readLogByDate("system", Date.now() + 3600_000, Date.now() + 7200_000);
    expect(lines.length).toBe(0);
  });

  it("日期筛选：请求日志同样按时间戳生效", () => {
    const lines = readLogByDate("requests", Date.now() - 3600_000, Date.now() + 60_000);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("NEW_REQ");
  });
});
