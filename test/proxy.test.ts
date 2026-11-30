import { describe, expect, it, beforeEach } from "bun:test";
import {
  pickProxy, resolveProxy, validateProxyUrl, resetProxyState,
  proxyKey, __test__, type ProxyConfig,
} from "../src/proxy.ts";

describe("代理池：pickProxy 选择策略（照 9router）", () => {
  beforeEach(() => resetProxyState());
  it("单个池直接返回", () => expect(pickProxy(["a"], "round-robin", "zen")).toBe("a"));
  it("round-robin 按 provider 独立轮转", () => {
    const ids = ["a", "b", "c"];
    expect(pickProxy(ids, "round-robin", "zen")).toBe("a");
    expect(pickProxy(ids, "round-robin", "zen")).toBe("b");
    expect(pickProxy(ids, "round-robin", "zen")).toBe("c");
    expect(pickProxy(ids, "round-robin", "zen")).toBe("a");
    expect(pickProxy(ids, "round-robin", "other")).toBe("a");
  });
  it("random 落在集合内", () => {
    const ids = ["a", "b", "c"];
    for (let i = 0; i < 20; i++) {
      const p = pickProxy(ids, "random", "zen");
      expect(p).not.toBeNull();
      expect(ids).toContain(p as string);
    }
  });
  it("none / 空列表", () => {
    expect(pickProxy(["a", "b"], "none", "zen")).toBe("a");
    expect(pickProxy([], "round-robin", "zen")).toBeNull();
  });
});

describe("代理池：validateProxyUrl", () => {
  it("允许 http/https/socks5/socks4", () => {
    expect(validateProxyUrl("http://127.0.0.1:8080")).toBeTruthy();
    expect(validateProxyUrl("https://proxy.com:443")).toBeTruthy();
    expect(validateProxyUrl("socks5://127.0.0.1:1080")).toBeTruthy();
    expect(validateProxyUrl("socks5h://host:1080")).toBeTruthy();
  });
  it("拒绝非法协议和注入字符", () => {
    expect(validateProxyUrl("ftp://host")).toBeNull();
    expect(validateProxyUrl("http://host\nX-Evil: 1")).toBeNull();
    expect(validateProxyUrl("not-a-url")).toBeNull();
  });
});

describe("代理池：resolveProxy 解析", () => {
  beforeEach(() => resetProxyState());
  const base: ProxyConfig = {
    strategy: "round-robin",
    pools: [
      { id: "p1", proxyUrl: "http://1.2.3.4:8080", isActive: true },
      { id: "p2", proxyUrl: "socks5://5.6.7.8:1080", isActive: true, strictProxy: true },
      { id: "p3", proxyUrl: "http://inactive:8080", isActive: false },
    ],
  };
  it("round-robin 选中 active 池并解析 URL", () => {
    const r1 = resolveProxy(base, "zen", "https://x");
    const r2 = resolveProxy(base, "zen", "https://x");
    expect(r1.poolId).toBe("p1");
    expect(r1.url).toBe("http://1.2.3.4:8080/");
    expect(r1.strict).toBe(false);
    expect(r2.poolId).toBe("p2");
    expect(r2.strict).toBe(true); // p2 是 strictProxy
  });
  it("isActive=false 被过滤", () => {
    expect(resolveProxy({ ...base, strategy: "none", poolId: "p3" }, "zen", "https://x").url).toBeNull();
  });
  it("noProxy 命中返回 url=null", () => {
    const cfg: ProxyConfig = { strategy: "none", poolId: "p1",
      pools: [{ id: "p1", proxyUrl: "http://1.2.3.4:8080", noProxy: "localhost,.internal.com", isActive: true }] };
    expect(resolveProxy(cfg, "zen", "http://localhost:8787/x").url).toBeNull();
    expect(resolveProxy(cfg, "zen", "https://opencode.ai/x").url).toBeTruthy();
  });
  it("无配置 / 空池 / __none__ 返回 none", () => {
    expect(resolveProxy(undefined, "zen", "https://x").url).toBeNull();
    expect(resolveProxy({ strategy: "none", pools: [] }, "zen", "https://x").source).toBe("none");
    expect(resolveProxy({ ...base, strategy: "none", poolId: "__none__" }, "zen", "https://x").url).toBeNull();
  });
});

describe("代理池：wreq session 缓存（照 9router opencodeTlsClient）", () => {
  beforeEach(() => resetProxyState());
  it("cipher list 是完整 17 个", () => {
    expect(__test__.OPENCODE_CIPHER_LIST.split(":").length).toBe(17);
  });
  it("proxyKey 去掉凭据，只留 scheme://host:port", () => {
    expect(proxyKey("http://user:pass@1.2.3.4:8080")).toBe("http://1.2.3.4:8080");
    expect(proxyKey("socks5://5.6.7.8:1080")).toBe("socks5://5.6.7.8:1080");
    expect(proxyKey("")).toBe("");
  });
});
