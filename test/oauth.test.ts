import { describe, expect, it } from "bun:test";
import { generatePKCE, base64Url } from "../src/providers/oauth.ts";
import { oauthDef } from "../src/providers/oauth-defs.ts";

describe("OAuth 框架", () => {
  it("PKCE：verifier 长度 43~128，challenge 是 S256 base64url（无 padding）", () => {
    for (let i = 0; i < 20; i++) {
      const { verifier, challenge } = generatePKCE();
      expect(verifier.length).toBeGreaterThanOrEqual(43);
      expect(verifier.length).toBeLessThanOrEqual(128);
      expect(/^[A-Za-z0-9\-._~]+$/.test(verifier)).toBe(true);
      expect(challenge).not.toContain("=");
      expect(challenge).not.toContain("+");
      expect(challenge).not.toContain("/");
      expect(challenge.length).toBe(43); // SHA-256 → base64url 无 padding = 43
    }
  });
  it("base64Url 正确编码", () => {
    expect(base64Url(new Uint8Array([251, 255, 190]))).toBe("-_--");
    expect(base64Url(new Uint8Array([1, 2, 3]))).toBe("AQID");
  });
});

describe("OAuth provider 配置", () => {
  it("Qoder：cn/global 两套端点，client_id 固定", () => {
    const cn = oauthDef("qoder", "cn")!;
    const gl = oauthDef("qoder", "global")!;
    expect(cn.authorizeUrl).toContain("qoder.com.cn");
    expect(cn.tokenUrl).toContain("openapi.qoder.com.cn");
    expect(gl.authorizeUrl).toContain("qoder.com");
    expect(gl.tokenUrl).toContain("openapi.qoder.sh");
    expect(cn.clientId).toBe("e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb");
    expect(cn.flow).toBe("device_code");
  });
  it("CodeBuddy：tokenUrl 指向 /v2/plugin/auth/token（授权页动态下发）", () => {
    const cn = oauthDef("codebuddy", "cn")!;
    expect(cn.tokenUrl).toContain("copilot.tencent.com/v2/plugin/auth/token");
    expect(cn.authorizeUrl).toBe(""); // 动态
  });
  it("Trae：取票走 ExchangeToken", () => {
    const cn = oauthDef("trae", "cn")!;
    expect(cn.tokenUrl).toContain("/cloudide/api/v3/trae/oauth/ExchangeToken");
    expect(cn.authorizeUrl).toContain("trae.cn");
  });
  it("未知 provider 返回 null", () => {
    expect(oauthDef("unknown", "cn")).toBeNull();
  });
});
