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
  loadCounters,
} from "../src/monitor.ts";

describe("监控（cpa 式累计计数，持久化）", () => {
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

  it("旧持久化桶只在同样 blockMs 下读回", () => {
    configureStats();
    record(200, "opencodezen");
    resetMonitor(); // 模拟重启，内存清零
    loadCounters();
    expect(getStatusBlocks().some(b => b.success > 0)).toBe(true);

    configureStats({ blockCount: 20, blockMinutes: 30 }); // 粒度变化：监控会先清内存旧桶
    resetMonitor();
    loadCounters();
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

  it("持久化：写入后 loadCounters 读回累计（重启不清零）", () => {
    record(200, "opencodezen");
    record(500, "opencodezen");
    const before = getOverview();
    resetMonitor();            // 模拟进程重启（内存清零）
    expect(getOverview().total_requests).toBe(0);
    loadCounters();            // 从磁盘读回
    expect(getOverview().total_requests).toBe(before.total_requests);
    expect(getOverview().success_count).toBe(before.success_count);
    expect(getOverview().error_count).toBe(before.error_count);
  });

  it("wipe 清零（内存与磁盘）", () => {
    record(200, "a");
    wipeCounters();
    loadCounters();
    expect(getOverview().total_requests).toBe(0);
    expect(getProviderStats().length).toBe(0);
  });
});
