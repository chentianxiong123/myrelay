import { describe, expect, it, beforeEach } from "bun:test";
import { record, getOverview, getTrend, getProviderStats, resetMonitor } from "../src/monitor.ts";

describe("监控（cpa 式内存态）", () => {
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

  it("趋势按分钟聚合", () => {
    record(200, "a");
    record(200, "a");
    record(500, "b");
    const t = getTrend();
    expect(t.length).toBe(1);
    expect(t[0].requests).toBe(3);
    expect(t[0].success).toBe(2);
    expect(t[0].errors).toBe(1);
    expect(t[0].minute).toMatch(/^\d\d:\d\d$/);
  });

  it("reset 清零", () => {
    record(200, "a");
    resetMonitor();
    expect(getOverview().total_requests).toBe(0);
    expect(getTrend().length).toBe(0);
    expect(getProviderStats().length).toBe(0);
  });
});
