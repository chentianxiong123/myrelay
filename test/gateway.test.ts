import { describe, expect, it } from "bun:test";
import { Gateway } from "../src/gateway.ts";
import type { InstanceConfig } from "../src/config.ts";

const insts: InstanceConfig[] = [
  { id: "a", template: "opencodezen", name: "直连", enabled: true, proxy: "" },
  { id: "b", template: "opencodezen", name: "ipv4", enabled: true, proxy: "http://1.2.3.4:8080" },
  { id: "c", template: "opencodezen", name: "ipv6", enabled: false, proxy: "http://[::1]:8080" },
];

describe("Gateway：黏性", () => {
  it("同一 session 固定同一个实例", () => {
    const g = new Gateway("sticky", 100);
    const a = g.select("session-A", insts)!.id;
    const b = g.select("session-A", insts)!.id;
    expect(a).toBe(b);
  });
  it("不同 session 可以落不同实例，但都在健康集合里", () => {
    const g = new Gateway("sticky", 100);
    const ids = new Set<string>();
    for (let i = 0; i < 20; i++) ids.add(g.select(`s${i}`, insts)!.id);
    expect(ids.has("a") || ids.has("b")).toBe(true);
    expect(ids.has("c")).toBe(false); // disabled 不参与
  });
});

describe("Gateway：健康 + 黏性联动", () => {
  it("实例失败后冷却，健康集合排除它", () => {
    const g = new Gateway("sticky", 5000);
    // 先固定 session-A 到某个实例
    const chosen = g.select("session-A", insts)!.id;
    g.fail("session-A", chosen);
    const pool = g.healthy(insts).map(i => i.id);
    expect(pool).not.toContain(chosen);
  });
  it("黏性绑到坏实例时解绑，下次重选别的", () => {
    const g = new Gateway("sticky", 5000);
    const first = g.select("session-A", insts)!.id;
    g.fail("session-A", first); // 解绑 + 冷却
    // 下一轮该 session 必须选到另一个（first 已冷却）
    const second = g.select("session-A", insts)!.id;
    expect(second).not.toBe(first);
  });
  it("ok 清冷却，实例恢复", () => {
    const g = new Gateway("sticky", 5000);
    const id = g.select("s", insts)!.id;
    g.fail("s", id);
    expect(g.healthy(insts).map(i => i.id)).not.toContain(id);
    g.ok(id);
    expect(g.healthy(insts).map(i => i.id)).toContain(id);
  });
  it("全部冷却时兜底放行（网关不彻底瘫痪）", () => {
    const g = new Gateway("sticky", 5000);
    const two = insts.slice(0, 2);
    g.fail(undefined, "a"); g.fail(undefined, "b");
    expect(g.healthy(two).length).toBe(2); // 兜底全放行
  });
});

describe("Gateway：默认停用", () => {
  it("enabled 缺失即停用，不参与选路", () => {
    const g = new Gateway("sticky", 100);
    const onlyDefault: InstanceConfig[] = [
      { id: "a", template: "opencodezen", name: "缺省", proxy: "" },
    ];
    expect(g.healthy(onlyDefault)).toEqual([]);
    expect(g.select("session-A", onlyDefault)).toBe(null);
  });

  it("显式 true 才启用", () => {
    const g = new Gateway("sticky", 100);
    const enabled: InstanceConfig[] = [
      { id: "a", template: "opencodezen", name: "手动开", enabled: true, proxy: "" },
    ];
    expect(g.healthy(enabled).map(i => i.id)).toEqual(["a"]);
    expect(g.select("session-A", enabled)?.id).toBe("a");
  });
});

describe("Gateway：其他策略", () => {
  it("round-robin 依次选", () => {
    const g = new Gateway("round-robin", 100);
    expect(g.select("s", insts)!.id).toBe("a");
    expect(g.select("s", insts)!.id).toBe("b");
    expect(g.select("s", insts)!.id).toBe("a");
  });
  it("status 返回黏性表与健康状态", () => {
    const g = new Gateway("sticky", 100);
    g.select("s", insts);
    const st = g.status();
    expect(Object.keys(st.sticky).length).toBe(1);
    expect(st.health).toBeTruthy();
  });
});

import { Gateway as GW } from "../src/gateway.ts";
describe("Gateway：账号池 / 代理池轮换", () => {
  it("账号池轮询选 key", () => {
    const g = new GW("round-robin", 100);
    const keys = ["k1", "k2", "k3"];
    expect(g.pickKey("i1", keys)).toBe("k1");
    expect(g.pickKey("i1", keys)).toBe("k2");
    expect(g.pickKey("i1", keys)).toBe("k3");
    expect(g.pickKey("i1", keys)).toBe("k1");
  });
  it("代理池轮询选 proxy", () => {
    const g = new GW("round-robin", 100);
    const ps = ["http://1.1.1.1:8080", "socks5://2.2.2.2:1080"];
    expect(g.pickProxy("i1", ps)).toBe("http://1.1.1.1:8080");
    expect(g.pickProxy("i1", ps)).toBe("socks5://2.2.2.2:1080");
  });
  it("空池返回 undefined", () => {
    const g = new GW("round-robin", 100);
    expect(g.pickKey("i1", [])).toBeUndefined();
    expect(g.pickProxy("i1", undefined)).toBeUndefined();
  });
});
