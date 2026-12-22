import { describe, expect, it } from "bun:test";
import { Gateway } from "../src/gateway.ts";
import { DEFAULT_STICKY_CONFIG, type InstanceConfig } from "../src/config.ts";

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

describe("Gateway：黏性缓存（学 cpa：TTL + 容量上限）", () => {
  it("TTL 是空闲超时：命中续期，空闲超过 TTL 才重选", () => {
    const g = new Gateway("sticky", 100, { ttlSeconds: 10, maxEntries: 100 });
    const pool = insts.slice(0, 2); // a、b，pickWeighted 按 rrIndex 轮询（确定性）
    const real = Date.now;
    try {
      let t = 1_000_000;
      Date.now = () => t;
      // 首次：rrIndex 0 → "a"
      expect(g.select("s", pool)!.id).toBe("a");
      // 5 秒后命中：TTL 内 → 沿用 "a"，不消耗 rrIndex
      t += 5_000;
      expect(g.select("s", pool)!.id).toBe("a");
      // 距上次命中再过 11 秒（> TTL 10s）→ 过期重选 → rrIndex 1 → "b"
      t += 11_000;
      expect(g.select("s", pool)!.id).toBe("b");
    } finally {
      Date.now = real;
    }
  });

  it("TTL 内反复命中会续期：总寿命可远超 TTL", () => {
    const g = new Gateway("sticky", 100, { ttlSeconds: 10, maxEntries: 100 });
    const pool = insts.slice(0, 2);
    const real = Date.now;
    try {
      let t = 1_000_000;
      Date.now = () => t;
      expect(g.select("s", pool)!.id).toBe("a");
      // 每 9 秒命中一次，累计 90 秒（远超 TTL）仍不换
      for (let i = 0; i < 10; i++) {
        t += 9_000;
        expect(g.select("s", pool)!.id).toBe("a");
      }
    } finally {
      Date.now = real;
    }
  });

  it("容量满时先清过期 pin，再考虑淘汰活跃 pin", () => {
    const g = new Gateway("sticky", 100, { ttlSeconds: 10, maxEntries: 2 });
    const pool = insts.slice(0, 2);
    const real = Date.now;
    try {
      let t = 1_000_000;
      Date.now = () => t;
      g.select("old1", pool);
      g.select("old2", pool);
      expect(g.stickyMap.size).toBe(2);
      t += 20_000; // 两条都超过 TTL
      g.select("new1", pool); // 容量满 → 先回收过期的
      expect(g.stickyMap.has("old1")).toBe(false);
      expect(g.stickyMap.has("old2")).toBe(false);
      expect(g.stickyMap.has("new1")).toBe(true);
      expect(g.stickyMap.size).toBe(1);
    } finally {
      Date.now = real;
    }
  });

  it("DEFAULT_STICKY_CONFIG：默认 1 天空闲超时 + 10000 条上限", () => {
    expect(DEFAULT_STICKY_CONFIG.ttlSeconds).toBe(86400);
    expect(DEFAULT_STICKY_CONFIG.maxEntries).toBe(10000);
  });

  it("容量上限：超过 maxEntries 淘汰最旧，缓存条目数不超限", () => {
    const g = new Gateway("sticky", 100, { ttlSeconds: 300, maxEntries: 2 });
    g.select("s1", insts);
    g.select("s2", insts);
    expect(Object.keys(g.status().sticky).length).toBe(2);
    g.select("s3", insts); // 满 → 淘汰最旧
    expect(Object.keys(g.status().sticky).length).toBe(2);
    // 淘汰后 s1/s2/s3 里只剩 2 个（被淘汰的那个下次重选）
    expect(Object.keys(g.status().sticky).length).toBeLessThanOrEqual(2);
  });

  it("命中复用会刷新 pin（续期）", () => {
    const g = new Gateway("sticky", 100, { ttlSeconds: 300, maxEntries: 1 });
    g.select("s", insts);
    // maxEntries=1 且已有 s 的 pin：再选 s 是命中，不触发淘汰（同一 key 覆盖）
    g.select("s", insts);
    expect(Object.keys(g.status().sticky).length).toBe(1);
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
  it("全部冷却时返回空池，不放行（上层据此回 503，而不是把请求打到必然失败的实例）", () => {
    const g = new Gateway("sticky", 5000);
    const two = insts.slice(0, 2);
    g.fail(undefined, "a"); g.fail(undefined, "b");
    expect(g.healthy(two).length).toBe(0);
    // 选路也必须返回 null，不能「兜底」挑一个
    expect(g.select("s", two)).toBeNull();
    expect(g.selectRoundRobin(two)).toBeNull();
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

describe("Gateway：黏住后坏了 → 舍弃 → 黏下一个（不回坏）", () => {
  it("故障后舍弃坏实例，黏下一个健康实例，之后不再回坏", () => {
    const g = new Gateway("sticky", 100);
    const good: InstanceConfig[] = [
      { id: "a", template: "opencodezen", name: "公共", enabled: true },
      { id: "b", template: "opencodezen", name: "keyed", enabled: true },
    ];
    expect(g.select("s1", good)!.id).toBe("a"); // 新会话轮询 → a
    g.fail("s1", "a", 429);                      // a 额度耗尽
    expect(g.select("s1", good)!.id).toBe("b"); // 舍弃 a → 黏 b
    for (let i = 0; i < 5; i++) expect(g.select("s1", good)!.id).toBe("b"); // 永久黏 b，不回 a
  });
  it("a 冷却过期后会话仍黏 b（不回 a）", async () => {
    const g = new Gateway("sticky", 50); // 冷却 50ms
    const good: InstanceConfig[] = [
      { id: "a", template: "opencodezen", enabled: true },
      { id: "b", template: "opencodezen", enabled: true },
    ];
    g.select("s1", good); // → a
    g.fail("s1", "a", 429);
    g.select("s1", good); // → b
    await new Promise(r => setTimeout(r, 80)); // 等 a 冷却过期
    expect(g.select("s1", good)!.id).toBe("b"); // 会话仍黏 b，不回 a
  });
});

describe("Gateway：免费层共享额度 → 同模板匿名实例一起冷却", () => {
  it("一个免费实例 429 → 同模板无 key 实例一起冷却，keyed 仍健康，会话迁 keyed", () => {
    const g = new Gateway("sticky", 100);
    const free: InstanceConfig[] = [
      { id: "v4", template: "opencodezen", name: "免费", enabled: true },
      { id: "v6", template: "opencodezen", name: "免费", enabled: true },
      { id: "key", template: "opencodezen", name: "keyed", apiKey: "x", enabled: true },
    ];
    g.select("s1", free); // 新会话 → v4（轮询）
    g.fail("s1", "v4", 429, free); // v4 免费额度耗尽（共享免费层）
    expect(g.select("s1", free)!.id).toBe("key"); // v4+v6 一起冷却 → 会话迁 keyed
    for (let i = 0; i < 3; i++) expect(g.select("s1", free)!.id).toBe("key"); // 黏 keyed
  });
  it("非配额错误（500）只冷却该实例，同模板其他实例不受影响", () => {
    const g = new Gateway("sticky", 100);
    const free: InstanceConfig[] = [
      { id: "v4", template: "opencodezen", enabled: true },
      { id: "v6", template: "opencodezen", enabled: true },
    ];
    g.fail("s1", "v4", 500, free); // 普通 500，非配额
    // v6 未被冷却 → 仍可选（健康池有 v6）
    const chosen = g.select("s1", free)!.id;
    expect(chosen).toBe("v6");
  });
});
