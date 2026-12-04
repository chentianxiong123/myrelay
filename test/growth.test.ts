import { describe, expect, it } from "bun:test";
import { traeAuthHeaders, traeRealmOf } from "../src/providers/trae-growth.ts";
import { buddyHeaders } from "../src/providers/buddy-growth.ts";

describe("成长中心：鉴权头", () => {
  it("Trae 国内版用 Cloud-IDE-JWT + x-ide-token（同 token）", () => {
    const h = traeAuthHeaders("tok123", "cn");
    expect(h["x-ide-token"]).toBe("tok123");
    expect(h["Authorization"]).toBe("Cloud-IDE-JWT tok123");
    expect(h["X-App-Id"]).toBe("6eefa01c-1036-4c7e-9ca5-d891f63bfcd8");
    expect(h["x-plugin-channel"]).toBe("icube-ai");
  });
  it("Trae 国际版用 Bearer", () => {
    const h = traeAuthHeaders("tok123", "intl");
    expect(h["Authorization"]).toBe("Bearer tok123");
  });
  it("Trae 设备头稳定（同 token 恒定，重启也不变）", () => {
    const a = traeAuthHeaders("tok123", "cn");
    const b = traeAuthHeaders("tok123", "cn");
    expect(a["X-Device-Id"]).toBe(b["X-Device-Id"]);
    expect(a["X-Machine-Id"]).toBe(b["X-Machine-Id"]);
    const c = traeAuthHeaders("other", "cn");
    expect(c["X-Device-Id"]).not.toBe(a["X-Device-Id"]);
  });
  it("Trae 区域判定：实例优先于模板", () => {
    expect(traeRealmOf({ id: "i", template: "trae", realm: "intl" } as any)).toBe("intl");
    expect(traeRealmOf({ id: "i", template: "trae" } as any, "intl")).toBe("intl");
    expect(traeRealmOf({ id: "i", template: "trae" } as any)).toBe("cn");
  });
  it("CodeBuddy 用 x-product:SaaS + Bearer", () => {
    const h = buddyHeaders("tok123");
    expect(h["X-Product"]).toBe("SaaS");
    expect(h["Authorization"]).toBe("Bearer tok123");
    // 未带用户维度时显式声明「无」，避免被当成共享账号
    expect(h["X-No-User-Id"]).toBe("1");
    expect(h["X-No-Enterprise-Id"]).toBe("1");
  });
});

import { buddyRealmOf } from "../src/providers/buddy-growth.ts";
describe("成长中心：区域判定", () => {
  it("CodeBuddy：实例 realm 优先于模板；缺省国内版", () => {
    expect(buddyRealmOf({ id: "i", template: "codebuddy", realm: "intl" } as any)).toBe("intl");
    expect(buddyRealmOf({ id: "i", template: "codebuddy" } as any, "intl")).toBe("intl");
    expect(buddyRealmOf({ id: "i", template: "codebuddy" } as any)).toBe("cn");
    expect(buddyRealmOf({ id: "i", template: "codebuddy", realm: "cn" } as any, "intl")).toBe("intl");
  });
});
