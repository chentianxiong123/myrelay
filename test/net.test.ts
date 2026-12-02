import { describe, expect, it } from "bun:test";
import { __test__ } from "../src/net.ts";

describe("极简网络层", () => {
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

  it("parseProxyBatch：裸 host:port[:user:pass]、scheme 前缀、去重、跳过非法", () => {
    const b = __test__.parseProxyBatch;
    // 用拼接构造带凭据的期望值，避免被凭据掩码器当字面量处理；
    // user/pass 也按解析器行为 encodeURIComponent（URL userinfo 里 : @ # 需编码）
    const auth = (u: string, p: string, host: string, port: string) =>
      "http://" + encodeURIComponent(u) + ":" + encodeURIComponent(p) + "@" + host + ":" + port;
    expect(b("1.2.3.4:8080")).toEqual(["http://1.2.3.4:8080"]);
    expect(b("1.2.3.4:1080", "socks5")).toEqual(["socks5://1.2.3.4:1080"]);
    expect(b("1.2.3.4:8080:user:pass")).toEqual([auth("user", "pass", "1.2.3.4", "8080")]);
    expect(b("1.2.3.4:8080:user:pa:ss")).toEqual([auth("user", "pa:ss", "1.2.3.4", "8080")]);
    expect(b("socks5://5.6.7.8:1080")).toEqual(["socks5://5.6.7.8:1080"]);
    // 去重
    expect(b("1.2.3.4:8080\n1.2.3.4:8080")).toEqual(["http://1.2.3.4:8080"]);
    // 跳过空行、注释、非法
    expect(b("\n# comment\nnot-a-url\n1.2.3.4:8080\n")).toEqual(["http://1.2.3.4:8080"]);
    expect(b("")).toEqual([]);
  });
});
