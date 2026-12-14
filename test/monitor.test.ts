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
  scrubSecrets,
} from "../src/monitor.ts";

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
