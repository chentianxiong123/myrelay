import { describe, expect, it } from "bun:test";
import { classifyError, mapModel, secondsToNextCheckin } from "../src/providers/dumate.ts";
import { runProviderAction } from "../src/providers/actions.ts";

describe("DuMate：模型别名", () => {
  it("claude-* / gpt-* / o1 / o3 全部别名到 model-text", () => {
    expect(mapModel("claude-sonnet-4.6")).toBe("model-text");
    expect(mapModel("gpt-5.5")).toBe("model-text");
    expect(mapModel("o1")).toBe("model-text");
    expect(mapModel("o3")).toBe("model-text");
  });

  it("云端路由名原样透传，不做别名", () => {
    for (const m of ["model-text", "kimi-k31", "glm-53", "glm-53-flash", "deepseek-v4-pro", "deepseek-v41-flash", "qwen38-flash"]) {
      expect(mapModel(m)).toBe(m);
    }
  });
});

describe("DuMate：错误分类", () => {
  it("402 → 额度耗尽（硬冷却到次日 04:00）", () => {
    expect(classifyError(402, "")).toBe("quota_exhausted");
  });

  it("401 → 会话失效；429 → 限流", () => {
    expect(classifyError(401, "")).toBe("session_dead");
    expect(classifyError(429, "")).toBe("rate_limited");
  });

  it("业务码 10001 / 10006 → 会话失效", () => {
    expect(classifyError(200, "code=10001")).toBe("session_dead");
    expect(classifyError(200, "code=10006")).toBe("session_dead");
  });

  it("文案命中「积分耗尽」等 → 额度耗尽", () => {
    expect(classifyError(200, "当前积分已耗尽，请明日再来")).toBe("quota_exhausted");
    expect(classifyError(200, "余额不足")).toBe("quota_exhausted");
  });

  it("无关状态与文案 → 无分类", () => {
    expect(classifyError(200, "ok")).toBeUndefined();
    expect(classifyError(500, "")).toBeUndefined();
  });
});

describe("DuMate：签到窗口", () => {
  it("返回值恒为正且不超过 24 小时", () => {
    for (const t of ["2026-12-03T00:30:00+08:00", "2026-12-03T06:00:00+08:00", "2026-12-03T22:00:00+08:00", "2026-12-03T03:59:59+08:00"]) {
      const s = secondsToNextCheckin(new Date(t));
      expect(s).toBeGreaterThan(0);
      expect(s).toBeLessThanOrEqual(24 * 3600);
    }
  });

  // 与本地时区无关的不变量：终点必落在某个本地 04:00:00
  it("终点必落在本地 04:00:00 整（跨任意时区成立）", () => {
    for (const t of ["2026-12-03T06:00:00+08:00", "2026-12-03T22:00:00+08:00", "2026-12-03T04:00:00+08:00"]) {
      const now = new Date(t);
      const end = new Date(now.getTime() + secondsToNextCheckin(now) * 1000);
      expect(end.getHours()).toBe(4);
      expect(end.getMinutes()).toBe(0);
      expect(end.getSeconds()).toBe(0);
    }
  });
});
describe("供应商动作注册表", () => {
  it("未知动作返回失败而非抛错", async () => {
    const r = await runProviderAction("dumate", "nope", {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("未知动作");
  });

  it("dumate.exchange 空 cookie 直接失败（不触网）", async () => {
    const r = await runProviderAction("dumate", "exchange", {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("Cookie");
  });
});
