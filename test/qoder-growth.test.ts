import { describe, expect, it } from "bun:test";
import { qoderRealmOf } from "../src/providers/qoder-growth.ts";

describe("Qoder 成长中心：区域判定", () => {
  it("缺省国内版；intl/global 归 global", () => {
    expect(qoderRealmOf({ id: "i", template: "qoder" } as any)).toBe("cn");
    expect(qoderRealmOf({ id: "i", template: "qoder" } as any, "global")).toBe("global");
    expect(qoderRealmOf({ id: "i", template: "qoder", realm: "intl" } as any)).toBe("global");
    expect(qoderRealmOf({ id: "i", template: "qoder", realm: "global" } as any)).toBe("global");
    expect(qoderRealmOf({ id: "i", template: "qoder", realm: "cn" } as any, "global")).toBe("cn");
  });
});
