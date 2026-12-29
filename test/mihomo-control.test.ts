import { afterEach, describe, expect, it } from "bun:test";
import { controllerBase, mihomoHeaders, listProviders, listNodes, healthCheckProvider } from "../src/mihomo-control.ts";

/**
 * mihomo controller API 客户端。
 *
 * 这里用假 fetch 锁协议细节：请求打到哪个路径、带不带 Bearer secret、
 * 过滤是不是在服务端做（2763 个节点不能全丢给前端）。
 */

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stubFetch(payload: unknown, seen?: Array<{ url: string; headers: Record<string, string> }>) {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen?.push({ url, headers });
    const body = payload === null ? "" : JSON.stringify(payload);
    return new Response(body, { status: payload === null ? 204 : 200, headers: { "content-type": "application/json" } });
  }) as any;
}

const providersPayload = {
  providers: {
    default: { vehicleType: "Compatible", proxies: [] },
    ermaozi: {
      vehicleType: "HTTP",
      updatedAt: "2026-12-29T13:00:00Z",
      proxies: [
        { name: "香港01", type: "Vmess", alive: true, history: [{ time: "t1", delay: 120 }] },
        { name: "日本02", type: "Vless", alive: true, history: [{ time: "t2", delay: 800 }] },
        { name: "美国03", type: "Trojan", alive: false, history: [{ time: "t3", delay: 0 }] },
      ],
    },
    ikuuu: {
      vehicleType: "HTTP",
      proxies: [{ name: "日本免费", type: "Shadowsocks", alive: true, history: [{ time: "t4", delay: 50 }] }],
    },
  },
};

describe("controllerBase / mihomoHeaders", () => {
  it("host:port 补 http://，完整 URL 原样", () => {
    expect(controllerBase("127.0.0.1:9090")).toBe("http://127.0.0.1:9090");
    expect(controllerBase("https://x.example/")).toBe("https://x.example");
    expect(controllerBase("")).toBe("http://127.0.0.1:9090");
  });

  it("有 secret 才带 Bearer", () => {
    expect(mihomoHeaders("s3cr3t")["authorization"]).toBe("Bearer s3cr3t");
    expect(mihomoHeaders("")["authorization"]).toBeUndefined();
  });
});

describe("listProviders", () => {
  it("只算 HTTP 订阅，统计节点数与存活数", async () => {
    stubFetch(providersPayload);
    const ps = await listProviders({ controller: "127.0.0.1:9090", secret: "s" });
    expect(ps.map(p => p.name)).toEqual(["ermaozi", "ikuuu"]);
    expect(ps[0].nodeCount).toBe(3);
    expect(ps[0].aliveCount).toBe(2);
    expect(ps[0].updatedAt).toBe("2026-12-29T13:00:00Z");
  });

  it("请求带 Bearer secret", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    stubFetch(providersPayload, seen);
    await listProviders({ controller: "127.0.0.1:9090", secret: "abc" });
    expect(seen[0].url).toBe("http://127.0.0.1:9090/providers/proxies");
    expect(seen[0].headers["authorization"]).toBe("Bearer abc");
  });
});

describe("listNodes 过滤", () => {
  it("按 provider 过滤", async () => {
    stubFetch(providersPayload);
    const ns = await listNodes({ controller: "127.0.0.1:9090", secret: "" }, { provider: "ikuuu" });
    expect(ns.map(n => n.name)).toEqual(["日本免费"]);
  });

  it("按 alive 过滤", async () => {
    stubFetch(providersPayload);
    const ns = await listNodes({ controller: "127.0.0.1:9090", secret: "" }, { alive: false });
    expect(ns.map(n => n.name)).toEqual(["美国03"]);
    expect(ns[0].delay).toBeNull();
  });

  it("按 maxDelay 过滤（无延迟的节点算不合格）", async () => {
    stubFetch(providersPayload);
    const ns = await listNodes({ controller: "127.0.0.1:9090", secret: "" }, { maxDelay: 200 });
    expect(ns.map(n => n.name)).toEqual(["香港01", "日本免费"]);
  });

  it("按关键词过滤（大小写不敏感）", async () => {
    stubFetch(providersPayload);
    const ns = await listNodes({ controller: "127.0.0.1:9090", secret: "" }, { q: "日本" });
    expect(ns.map(n => n.name)).toEqual(["日本02", "日本免费"]);
  });

  it("组合过滤：provider + alive", async () => {
    stubFetch(providersPayload);
    const ns = await listNodes({ controller: "127.0.0.1:9090", secret: "" }, { provider: "ermaozi", alive: true });
    expect(ns.map(n => n.name)).toEqual(["香港01", "日本02"]);
    expect(ns[0].provider).toBe("ermaozi");
    expect(ns[0].delay).toBe(120);
  });
});

describe("healthCheckProvider", () => {
  it("命中 provider healthcheck 端点", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    stubFetch(null, seen);
    await healthCheckProvider({ controller: "127.0.0.1:9090", secret: "x" }, "ermaozi");
    expect(seen[0].url).toBe("http://127.0.0.1:9090/providers/proxies/ermaozi/healthcheck");
  });

  it("provider 名要 URL 编码", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    stubFetch(null, seen);
    await healthCheckProvider({ controller: "127.0.0.1:9090", secret: "" }, "免费 池");
    expect(seen[0].url).toContain("healthcheck");
    expect(seen[0].url).not.toContain(" ");
  });
});
