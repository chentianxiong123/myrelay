import { describe, expect, it, beforeEach } from "bun:test";
import {
  selectRoute, availableRoutes, markRouteFailed, validateProxyUrl, resetProxyState,
  proxyKey, __test__, type RouteConfig,
} from "../src/proxy.ts";

const CFG: RouteConfig = {
  strategy: "round-robin",
  connections: [
    { id: "anon-ipv4", auth: { type: "public" }, sessionSeed: "seed-a", egress: { type: "proxy", proxyUrl: "http://1.2.3.4:8080" } },
    { id: "anon-ipv6", auth: { type: "public" }, sessionSeed: "seed-b", egress: { type: "proxy", proxyUrl: "http://[2001:db8::1]:8080" } },
    { id: "key-direct", auth: { type: "key", apiKey: "oc_sk_test" }, egress: { type: "direct" } },
  ],
};

describe("多元路由：selectRoute 选路", () => {
  beforeEach(() => resetProxyState());

  it("round-robin 依次选三条路", () => {
    expect(selectRoute(CFG, "hy4-flash-free", "zen", "s1")!.connection.id).toBe("anon-ipv4");
    expect(selectRoute(CFG, "hy4-flash-free", "zen", "s1")!.connection.id).toBe("anon-ipv6");
    expect(selectRoute(CFG, "hy4-flash-free", "zen", "s1")!.connection.id).toBe("key-direct");
    expect(selectRoute(CFG, "hy4-flash-free", "zen", "s1")!.connection.id).toBe("anon-ipv4");
  });

  it("每条路带出正确的身份 / session 种子 / 出口", () => {
    const r1 = selectRoute(CFG, "hy4-flash-free", "zen", "s1")!;
    expect(r1.auth).toBe("public");
    expect(r1.sessionSeed).toBe("seed-a");
    expect(r1.proxyUrl).toBe("http://1.2.3.4:8080/");
    const r3 = selectRoute(CFG, "hy4-flash-free", "zen", "s1")!;
    selectRoute(CFG, "hy4-flash-free", "zen", "s1"); // 跳过到第三条
    expect(r3.auth).toBe("public");
    // 直接构造单路验证 key 身份
    const keyCfg: RouteConfig = { strategy: "round-robin", connections: [CFG.connections[2]] };
    const rk = selectRoute(keyCfg, "hy4-flash-free", "zen", "s1")!;
    expect(rk.auth).toBe("oc_sk_test");
    expect(rk.proxyUrl).toBeNull();
  });

  it("sticky：同一 session 固定同一路", () => {
    const sticky: RouteConfig = { ...CFG, strategy: "sticky" };
    const a = selectRoute(sticky, "hy4-flash-free", "zen", "session-alice")!.connection.id;
    const b = selectRoute(sticky, "hy4-flash-free", "zen", "session-alice")!.connection.id;
    expect(a).toBe(b);
    // 不同 session 可能不同路（不强制，但验证是 hash 决定的）
    expect(availableRoutes(sticky, "hy4-flash-free").length).toBe(3);
  });

  it("random 带权：权重高的被选中概率更高", () => {
    const weighted: RouteConfig = { strategy: "random", connections: [
      { id: "heavy", weight: 99, egress: { type: "direct" } },
      { id: "light", weight: 1, egress: { type: "direct" } },
    ]};
    let heavyCount = 0;
    for (let i = 0; i < 100; i++) if (selectRoute(weighted, "m", "zen", "s")!.connection.id === "heavy") heavyCount++;
    expect(heavyCount).toBeGreaterThan(80);
  });

  it("models 白名单：只选匹配模型的路", () => {
    const cfg: RouteConfig = { strategy: "round-robin", connections: [
      { id: "m1", models: ["model-a"], egress: { type: "direct" } },
      { id: "m2", models: ["model-b"], egress: { type: "direct" } },
    ]};
    expect(selectRoute(cfg, "model-a", "zen", "s")!.connection.id).toBe("m1");
    expect(selectRoute(cfg, "model-b", "zen", "s")!.connection.id).toBe("m2");
    expect(selectRoute(cfg, "model-c", "zen", "s")).toBeNull();
  });

  it("health：失败的路被冷却，暂时不选", () => {
    const cfg: RouteConfig = { strategy: "health", cooldownMs: 60000, connections: CFG.connections };
    markRouteFailed("anon-ipv4", 60000);
    const ids = new Set<string>();
    for (let i = 0; i < 6; i++) ids.add(selectRoute(cfg, "hy4-flash-free", "zen", "s")!.connection.id);
    expect(ids.has("anon-ipv4")).toBe(false); // 冷却的路没被选
    expect(ids.size).toBe(2);
  });

  it("isActive=false 的路被排除", () => {
    const cfg: RouteConfig = { strategy: "round-robin", connections: [
      { id: "off", isActive: false, egress: { type: "direct" } },
      { id: "on", isActive: true, egress: { type: "direct" } },
    ]};
    expect(selectRoute(cfg, "m", "zen", "s")!.connection.id).toBe("on");
  });
});

describe("工具函数", () => {
  it("validateProxyUrl 支持 ipv6 literal 和 socks", () => {
    expect(validateProxyUrl("http://[2001:db8::1]:8080")).toBeTruthy();
    expect(validateProxyUrl("socks5://1.2.3.4:1080")).toBeTruthy();
    expect(validateProxyUrl("ftp://x")).toBeNull();
    expect(validateProxyUrl("http://x\nEvil: 1")).toBeNull();
  });
  it("proxyKey 去凭据", () => {
    expect(proxyKey("http://user:pass@1.2.3.4:8080")).toBe("http://1.2.3.4:8080");
    expect(proxyKey("http://[2001:db8::1]:8080")).toBe("http://[2001:db8::1]:8080");
  });
  it("cipher list 17 个", () => expect(__test__.OPENCODE_CIPHER_LIST.split(":").length).toBe(17));
});
