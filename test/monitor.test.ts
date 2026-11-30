import { describe, expect, it, beforeEach } from "bun:test";
import { record, getOverview, getTrend, resetMonitor } from "../src/monitor.ts";

describe("监控（cpa 式内存态）", () => {
  beforeEach(() => resetMonitor());

  it("成功/失败计数与成功率", () => {
    record(200, "oz-direct", "hy4-flash-free");
    record(200, "oz-direct", "hy4-flash-free");
    record(429, "oz-alt", "hy4-flash-free", "free limit");
    const o = getOverview();
    expect(o.total_requests).toBe(3);
    expect(o.success_count).toBe(2);
    expect(o.error_count).toBe(1);
    expect(o.success_rate).toBeCloseTo(66.67, 1);
  });

  it("趋势按分钟聚合", () => {
    record(200, "a", "m");
    record(200, "a", "m");
    record(500, "b", "m");
    const t = getTrend();
    expect(t.length).toBe(1);
    expect(t[0].requests).toBe(3);
    expect(t[0].success).toBe(2);
    expect(t[0].errors).toBe(1);
    expect(t[0].minute).toMatch(/^\d\d:\d\d$/);
  });

  it("reset 清零", () => {
    record(200, "a", "m");
    resetMonitor();
    expect(getOverview().total_requests).toBe(0);
    expect(getTrend().length).toBe(0);
  });
});
