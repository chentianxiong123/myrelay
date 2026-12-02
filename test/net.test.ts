import { describe, expect, it, beforeEach } from "bun:test";
import { __test__, resetNetState } from "../src/net.ts";

describe("极简网络层", () => {
  beforeEach(() => resetNetState());

  it("cipher list 是完整 17 个（与 Bun 指纹 hash 5b57614c22b0 一致）", () => {
    expect(__test__.OPENCODE_CIPHER_LIST.split(":").length).toBe(17);
  });

  it("proxyKey 去凭据，只留 scheme://host:port", () => {
    expect(__test__.proxyKey("http://user:pass@1.2.3.4:8080")).toBe("http://1.2.3.4:8080");
    expect(__test__.proxyKey("socks5://5.6.7.8:1080")).toBe("socks5://5.6.7.8:1080");
    expect(__test__.proxyKey("http://[2001:db8::1]:8080")).toBe("http://[2001:db8::1]:8080");
  });

  it("空 URL 返回空 key", () => expect(__test__.proxyKey("")).toBe(""));

  it("schemeOf 识别 http/https/socks5，非法返回空串", () => {
    expect(__test__.schemeOf("http://1.2.3.4:8080")).toBe("http:");
    expect(__test__.schemeOf("https://1.2.3.4:8443")).toBe("https:");
    expect(__test__.schemeOf("socks5://5.6.7.8:1080")).toBe("socks5:");
    expect(__test__.schemeOf("socks5h://5.6.7.8:1080")).toBe("socks5h:");
    expect(__test__.schemeOf("")).toBe("");
    expect(__test__.schemeOf("not a url")).toBe("");
  });

  it("noProxyMatch：* 全匹配、.域含子域、裸域含子域、空列表不匹配", () => {
    const m = __test__.noProxyMatch;
    expect(m("api.example.com", "*")).toBe(true);
    expect(m("example.com", ".example.com")).toBe(true);
    expect(m("a.example.com", ".example.com")).toBe(true);
    expect(m("example.com", "example.com")).toBe(true);
    expect(m("a.example.com", "example.com")).toBe(true);
    expect(m("other.com", "example.com")).toBe(false);
    expect(m("example.com", "api.other.com, other.com")).toBe(false);
    expect(m("other.com", "api.other.com, other.com")).toBe(true);
    expect(m("example.com", "")).toBe(false);
    expect(m("example.com", "  ,  ")).toBe(false);
  });

  it("parseEgressIp：cloudflare trace 的 ip= 行与纯文本都识别，无关文本返回空", () => {
    const p = __test__.parseEgressIp;
    expect(p("ip=1.2.3.4\nts=1720000000\n")).toBe("1.2.3.4");
    expect(p("ip=2606:4700::1111\n")).toBe("2606:4700::1111");
    expect(p("1.2.3.4\n")).toBe("1.2.3.4");
    expect(p("<!DOCTYPE html><html>nope</html>")).toBe("");
    expect(p("")).toBe("");
  });
});
