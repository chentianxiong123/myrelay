import { describe, expect, it, beforeEach } from "bun:test";
import { record, getOverview, getProviderStats, resetMonitor, wipeCounters, loadCounters } from "../src/monitor.ts";

describe("监控（cpa 式累计计数，持久化）", () => {
  beforeEach(() => resetMonitor());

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
