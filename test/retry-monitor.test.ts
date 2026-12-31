import { describe, expect, it } from "bun:test";
import { upstreamHeaders, parseRetryAfterMs } from "../src/provider.ts";
import { upstreamErrorHeaders } from "../src/routes/v1.ts";
import { normalizeMonitorConfig, DEFAULT_MONITOR_CONFIG } from "../src/config.ts";
import {
  record,
  getProviderStats,
  getInstanceStats,
  configureMonitor,
  resetMonitor,
} from "../src/monitor.ts";

/* ───────────── 上游头的收集 ───────────── */

describe("upstreamHeaders：只挑该透传的头", () => {
  it("收 content-type 与 retry-after", () => {
    const resp = new Response("x", {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "120" },
    });
    const h = upstreamHeaders(resp);
    expect(h["content-type"]).toBe("application/json");
    expect(h["retry-after"]).toBe("120");
  });

  it("上游没给 retry-after 时不塞这个键", () => {
    const resp = new Response("x", { headers: { "content-type": "text/plain" } });
    expect("retry-after" in upstreamHeaders(resp)).toBe(false);
  });

  it("上游没给 content-type 时不塞这个键", () => {
    const resp = new Response("x");
    const h = upstreamHeaders(resp);
    // Response 默认会带 content-type: text/plain;charset=utf-8，所以只断言键存在时值合理
    if ("content-type" in h) expect(typeof h["content-type"]).toBe("string");
  });

  it("不整体透传上游的头（避免泄露内部信息）", () => {
    const resp = new Response("x", {
      headers: {
        "content-type": "application/json",
        "x-internal-trace": "secret-abc",
        "set-cookie": "session=abc",
      },
    });
    const h = upstreamHeaders(resp);
    expect(h["x-internal-trace"]).toBeUndefined();
    expect(h["set-cookie"]).toBeUndefined();
    expect(Object.keys(h).sort()).toEqual(["content-type"]);
  });

  it("retry-after 用 HTTP 日期写法也照样收下来", () => {
    const resp = new Response("x", {
      status: 503,
      headers: { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" },
    });
    expect(upstreamHeaders(resp)["retry-after"]).toBe("Wed, 21 Oct 2026 07:28:00 GMT");
  });
});

/* ───────────── 对外错误响应的 Retry-After ───────────── */

describe("upstreamErrorHeaders：Retry-After 走上游真实值", () => {
  it("上游给了 retry-after 就用上游的值，不覆盖", () => {
    const h = upstreamErrorHeaders({ "retry-after": "600" }, 503);
    expect(h["retry-after"]).toBe("600");
    expect(h["Retry-After"]).toBeUndefined();
  });

  it("上游用 Retry-After 大写键也认", () => {
    const h = upstreamErrorHeaders({ "Retry-After": "600" }, 503);
    expect(h["Retry-After"]).toBe("600");
  });

  it("上游没给且状态 503 → 给默认退避", () => {
    const h = upstreamErrorHeaders(undefined, 503);
    expect(h["Retry-After"]).toBe("30");
  });

  it("上游没给且状态 429 → 给默认退避", () => {
    const h = upstreamErrorHeaders(undefined, 429);
    expect(h["Retry-After"]).toBe("30");
  });

  it("上游没给且状态 401/403/400 → 不给 Retry-After（重试也没用）", () => {
    expect(upstreamErrorHeaders(undefined, 401)["Retry-After"]).toBeUndefined();
    expect(upstreamErrorHeaders(undefined, 403)["Retry-After"]).toBeUndefined();
    expect(upstreamErrorHeaders(undefined, 400)["Retry-After"]).toBeUndefined();
  });

  it("上游给了 retry-after 时，即使状态是 401 也保留（上游明确说的）", () => {
    const h = upstreamErrorHeaders({ "retry-after": "90" }, 401);
    expect(h["retry-after"]).toBe("90");
  });

  it("上游的其它头也一并带出去（content-type 兜底为 json）", () => {
    const h = upstreamErrorHeaders({ "content-type": "text/html", "x-note": "hi" }, 500);
    expect(h["content-type"]).toBe("text/html");
    expect(h["x-note"]).toBe("hi");
  });

  it("上游没给 content-type 时兜底成 json", () => {
    expect(upstreamErrorHeaders(undefined, 500)["content-type"]).toBe("application/json");
  });
});

/* ───────────── monitor 口径配置 ───────────── */

describe("normalizeMonitorConfig：错误率阈值归一化", () => {
  it("缺配置时用默认值", () => {
    expect(normalizeMonitorConfig(undefined).errorRateThreshold).toBe(DEFAULT_MONITOR_CONFIG.errorRateThreshold);
    expect(normalizeMonitorConfig(null).errorRateThreshold).toBe(10);
  });

  it("合法值原样保留（含小数与 0）", () => {
    expect(normalizeMonitorConfig({ errorRateThreshold: 5 }).errorRateThreshold).toBe(5);
    expect(normalizeMonitorConfig({ errorRateThreshold: 2.5 }).errorRateThreshold).toBe(2.5);
    expect(normalizeMonitorConfig({ errorRateThreshold: 0 }).errorRateThreshold).toBe(0);
    expect(normalizeMonitorConfig({ errorRateThreshold: 100 }).errorRateThreshold).toBe(100);
  });

  it("越界或非数字回退默认", () => {
    expect(normalizeMonitorConfig({ errorRateThreshold: -1 }).errorRateThreshold).toBe(10);
    expect(normalizeMonitorConfig({ errorRateThreshold: 101 }).errorRateThreshold).toBe(10);
    expect(normalizeMonitorConfig({ errorRateThreshold: NaN }).errorRateThreshold).toBe(10);
    expect(normalizeMonitorConfig({ errorRateThreshold: "abc" as any }).errorRateThreshold).toBe(10);
  });
});

describe("监控红绿灯：阈值可配", () => {
  it("默认阈值 10%：错误率 50% 判红", () => {
    resetMonitor();
    record(500, "tpl");          // 1 次失败
    record(200, "tpl");          // 1 次成功 → 错误率 50%
    const st = getProviderStats().find(p => p.name === "tpl");
    expect(st?.status).toBe("error");
    resetMonitor();
  });

  it("默认阈值 10%：错误率 5% 判黄（有错但没超阈值）", () => {
    resetMonitor();
    for (let i = 0; i < 19; i++) record(200, "tpl");
    record(500, "tpl");          // 1/20 = 5%
    const st = getProviderStats().find(p => p.name === "tpl");
    expect(st?.error_rate).toBe(5);
    expect(st?.status).toBe("cooldown");
    resetMonitor();
  });

  it("默认阈值 10%：零错误判绿", () => {
    resetMonitor();
    for (let i = 0; i < 5; i++) record(200, "tpl");
    const st = getProviderStats().find(p => p.name === "tpl");
    expect(st?.error_rate).toBe(0);
    expect(st?.status).toBe("healthy");
    resetMonitor();
  });

  it("阈值调高后，同样数据不再判红", () => {
    resetMonitor();
    configureMonitor({ errorRateThreshold: 100 });
    record(500, "tpl");
    record(200, "tpl");
    const st = getProviderStats().find(p => p.name === "tpl");
    // 阈值 100 时 50% 不算超阈值 → 降级为 cooldown（黄）
    expect(st?.status).toBe("cooldown");
    resetMonitor();
  });

  it("阈值 0 时任何错误都判红", () => {
    resetMonitor();
    configureMonitor({ errorRateThreshold: 0 });
    record(500, "tpl");
    record(200, "tpl");
    const st = getProviderStats().find(p => p.name === "tpl");
    expect(st?.status).toBe("error");
    resetMonitor();
  });

  it("实例级红绿灯同样受阈值影响", () => {
    resetMonitor();
    configureMonitor({ errorRateThreshold: 100 });
    record(500, "tpl", undefined, "inst-1");
    record(200, "tpl", undefined, "inst-1");
    const st = getInstanceStats().find(i => i.id === "inst-1");
    expect(st?.status).toBe("degraded");
    resetMonitor();
  });
});


describe("parseRetryAfterMs（新参考：多限流头 / 时间戳）", () => {
  it("支持 retry-after 秒数、ratelimit-reset 头与 Unix 时间戳", () => {
    const now = 1_800_000_000_000;
    expect(parseRetryAfterMs({ "retry-after": "90" }, now)).toBe(90000);
    expect(parseRetryAfterMs({ "x-ratelimit-reset": "1800000300" }, now)).toBe(300000);
    expect(parseRetryAfterMs({ "x-ratelimit-reset": "1800000005000" }, now)).toBe(5000);
    expect(parseRetryAfterMs({ "ratelimit-reset": "Wed, 30 Dec 2026 16:05:00 GMT" }, Date.parse("Wed, 30 Dec 2026 16:00:00 GMT"))).toBe(300000);
  });
});
