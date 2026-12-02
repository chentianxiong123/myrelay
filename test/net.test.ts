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
});
