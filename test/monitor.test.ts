import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import {
  record,
  getOverview,
  getProviderStats,
  getStatusBlocks,
  getStatsConfig,
  configureStats,
  resetMonitor,
  wipeCounters,
  runSilent,
  getLogDir,
  scrubSecrets,
  setLogPath,
  logSystem,
  getLogIoFailures,
  __resetLogIoFailures,
} from "../src/monitor.ts";
import { projectRoot } from "../src/config.ts";
import { writeFileSync, rmSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

describe("日志脱敏（防止 API key 明文落盘）", () => {
  it("抹掉 sk- 开头的密钥", () => {
    const out = scrubSecrets("authorization: Bearer sk-x2DI2kDy4ZUIoSh989457F3Q8qIikJv3g6tnLWOvrtTJqvMQ");
    expect(out).not.toContain("sk-x2DI2kDy4ZUIoSh989457F3Q8qIikJv3g6tnLWOvrtTJqvMQ");
    expect(out).toContain("***");
  });

  it("抹掉 Bearer 后的令牌（不带前缀的形态）", () => {
    const out = scrubSecrets("Bearer abcdefghijklmnopqrstuvwxyz");
    expect(out).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(out).toContain("Bearer ***");
  });

  it("抹掉 api_key= / apiKey: 形态", () => {
    expect(scrubSecrets("api_key=ABCDEFGHIJKLMNOP")).not.toContain("ABCDEFGHIJKLMNOP");
    expect(scrubSecrets("apikey: ABCDEFGHIJKLMNOP")).not.toContain("ABCDEFGHIJKLMNOP");
  });

  it("抹掉 oc_sk_ / nvapi- 形态", () => {
    expect(scrubSecrets("oc_sk_abcdefghijklmn")).not.toContain("oc_sk_abcdefghijklmn");
    expect(scrubSecrets("nvapi-abcdefghijklmnop")).not.toContain("nvapi-abcdefghijklmnop");
  });

  it("普通文本不受影响", () => {
    const msg = "rate limit exceeded, please retry";
    expect(scrubSecrets(msg)).toBe(msg);
  });
});

describe("监控（内存态计数，重启清零）", () => {
  beforeEach(() => resetMonitor());
  afterEach(() => { configureStats(); resetMonitor(); });

  it("统计窗口可配置（块数 × 每格分钟）", () => {
    configureStats({ blockCount: 12, blockMinutes: 5 });
    const s = getStatsConfig();
    expect(s.blockCount).toBe(12);
    expect(s.blockMinutes).toBe(5);
    expect(s.blockMs).toBe(5 * 60 * 1000);
    expect(getStatusBlocks().length).toBe(12);
  });

  it("改每格分钟会重置时间轴，只改块数保留", () => {
    configureStats({ blockCount: 20, blockMinutes: 10 });
    record(200, "opencodezen");
    expect(getStatusBlocks().length).toBe(20);
    expect(getStatusBlocks().some(b => b.success > 0)).toBe(true);

    configureStats({ blockCount: 30, blockMinutes: 10 });
    expect(getStatusBlocks().length).toBe(30);
    expect(getStatusBlocks().some(b => b.success > 0)).toBe(true);

    configureStats({ blockCount: 20, blockMinutes: 20 });
    expect(getStatsConfig().blockMs).toBe(20 * 60 * 1000);
    expect(getStatusBlocks().length).toBe(20);
    expect(getStatusBlocks().some(b => b.success > 0)).toBe(false);
  });

  it("成功/失败计数与成功率", () => {
    record(200, "opencodezen");
    record(200, "opencodezen");
    record(429, "opencodezen", "free limit");
    const o = getOverview();
    expect(o.total_requests).toBe(3);
    expect(o.success_count).toBe(2);
    expect(o.error_count).toBe(1);
    expect(o.success_rate).toBeCloseTo(66.67, 1);
  });

  it("按供应商聚合 + 状态（cpa 风格）", () => {
    record(200, "opencodezen");
    record(200, "opencodezen");
    const p = getProviderStats().find(x => x.name === "opencodezen")!;
    expect(p.total_requests).toBe(2);
    expect(p.error_rate).toBe(0);
    expect(p.status).toBe("healthy");
    record(500, "opencodezen");
    const p2 = getProviderStats().find(x => x.name === "opencodezen")!;
    expect(p2.error_rate).toBeCloseTo(33.33, 1);
    expect(p2.status).toBe("error"); // >10% 即 error（cpa 规则）
  });

  it("重启清零（内存态）", () => {
    record(200, "opencodezen");
    record(500, "opencodezen");
    resetMonitor();            // 模拟进程重启（内存清零）
    expect(getOverview().total_requests).toBe(0);
    expect(getOverview().success_count).toBe(0);
    expect(getOverview().error_count).toBe(0);
  });

  it("wipe 清零", () => {
    record(200, "a");
    wipeCounters();
    expect(getOverview().total_requests).toBe(0);
    expect(getProviderStats().length).toBe(0);
  });
});

/**
 * 静默记账：面板「测试示例」期间的请求不进统计。
 *
 * 以前是一个全局布尔：批量测试并发时，先结束的那条测试会把开关提前关掉，
 * 后面的测试反而把 4xx 记进监控（测试污染统计，正好是它要防的东西）。
 * 现在按异步作用域隔离。
 */
describe("静默记账（测试示例不污染统计）", () => {
  it("静默作用域内的 record 不计入统计", async () => {
    wipeCounters();
    await runSilent(async () => { record(500, "silent-probe"); });
    expect(getOverview().total_requests).toBe(0);
  });

  it("并发：静默作用域不泄漏到其它异步链", async () => {
    wipeCounters();
    const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
    await Promise.all([
      runSilent(async () => { await sleep(20); record(500, "silent-late"); }),
      (async () => { await sleep(5); record(200, "real-user"); })(),
    ]);
    // 只有真实请求那条记账；静默那条（更晚结束）不算
    expect(getOverview().total_requests).toBe(1);
    expect(getOverview().success_count).toBe(1);
  });
});

/**
 * 日志自己坏掉时必须留下痕迹。
 *
 * 以前 logSystem / logRequest 的 catch 是空的：磁盘满、目录没权限、路径被删，
 * 日志一个字节都写不下来，但面板日志区只是「一片空白」—— 和「一个请求都
 * 没来过」长得一模一样。现在改成计数 + 每 60 秒最多往 stderr 吼一次。
 */
describe("日志 I/O 失败上报（不再静默）", () => {
  // setLogPath 的路径是**相对 projectRoot** 的（LOG_DIR = join(projectRoot(), customLogPath)），
  // 所以拿一个「同名文件已存在」的路径当阻塞物，mkdir 必 ENOTDIR。
  const blockerName = "logs-test-blocker";
  const blocker = join(projectRoot(), blockerName);

  beforeEach(() => {
    rmSync(blocker, { recursive: true, force: true });
    writeFileSync(blocker, "我不是目录");
    __resetLogIoFailures();
  });

  afterEach(() => {
    setLogPath(process.env.MYRELAY_TEST_LOG_DIR || "");              // 恢复默认 logs/ 目录
    rmSync(blocker, { recursive: true, force: true });
    __resetLogIoFailures();
  });

  it("日志目录建不出来 → 计数 +1", () => {
    expect(getLogIoFailures()).toBe(0);
    setLogPath(`${blockerName}/sub`);
    expect(getLogIoFailures()).toBeGreaterThan(0);
  });

  it("logSystem 写不进去 → 计数 +1（而不是悄悄没了）", () => {
    setLogPath(`${blockerName}/sub`);
    __resetLogIoFailures();
    expect(getLogIoFailures()).toBe(0);
    logSystem("probe", "这条注定写不进去", "error");
    expect(getLogIoFailures()).toBe(1);
  });

  it("日志路径正常时计数保持 0，且真的写进该目录（用临时目录，不污染生产 logs/）", () => {
    // 以前这条用例写的是真实 logs/system.log —— 跑一次测试就往生产日志里塞一条
    // [ERROR] probe_ok，面板上看就像真出过故障。
    const tmp = mkdtempSync(join(tmpdir(), "myrelay-log-"));
    try {
      setLogPath(tmp);           // 绝对路径：顺手覆盖「绝对路径被 join 拼坏」的回归
      __resetLogIoFailures();
      expect(getLogIoFailures()).toBe(0);
      logSystem("probe_ok", "能写进去", "error");
      expect(getLogIoFailures()).toBe(0);
      expect(getLogDir()).toBe(tmp);
      expect(readFileSync(join(tmp, "system.log"), "utf8")).toContain("probe_ok");
    } finally {
      setLogPath(process.env.MYRELAY_TEST_LOG_DIR || "");
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
