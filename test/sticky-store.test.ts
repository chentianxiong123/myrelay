import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadSticky,
  saveSticky,
  flushSticky,
  setStickyPersistEnabled,
  bindStickySource,
  resetStickyBinding,
  stickyFilePath,
  __setStickyFilePath,
} from "../src/sticky-store.ts";
import { Gateway } from "../src/gateway.ts";
import type { StickyEntry } from "../src/gateway.ts";
import { DEFAULT_STICKY_CONFIG, type InstanceConfig } from "../src/config.ts";

let dir: string;
const TTL = 3600; // 1 小时

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sticky-"));
  __setStickyFilePath(join(dir, "sticky.json"));
  resetStickyBinding();
});

afterEach(() => {
  __setStickyFilePath(null);
  resetStickyBinding();
  rmSync(dir, { recursive: true, force: true });
});

describe("sticky 落盘：往返", () => {
  it("save 后 load 拿到同样的 pin", () => {
    const map = new Map<string, StickyEntry>([
      ["s1\u0000freepi/m1", { instanceId: "a", pinnedAt: 1000 }],
      ["s2\u0000agnes/m2", { instanceId: "b", pinnedAt: 2000, failed: true }],
    ]);
    saveSticky(map, TTL, 2000);
    const back = loadSticky(TTL, 2000);
    expect(back.size).toBe(2);
    expect(back.get("s1\u0000freepi/m1")).toEqual({ instanceId: "a", pinnedAt: 1000 });
    expect(back.get("s2\u0000agnes/m2")).toEqual({ instanceId: "b", pinnedAt: 2000, failed: true });
  });

  it("文件不存在 → 空 Map（首次启动）", () => {
    expect(loadSticky(TTL).size).toBe(0);
  });

  it("写盘是原子的：不留下 .tmp", () => {
    saveSticky(new Map([["k", { instanceId: "a", pinnedAt: 1 }]]), TTL, 1);
    expect(existsSync(join(dir, "sticky.json"))).toBe(true);
    expect(existsSync(join(dir, "sticky.json.tmp"))).toBe(false);
  });
});

describe("sticky 落盘：过期条目两头都剪", () => {
  it("save 时不写已过期的条目", () => {
    const now = 10_000_000;
    const map = new Map<string, StickyEntry>([
      ["fresh", { instanceId: "a", pinnedAt: now - 1000 }],
      ["stale", { instanceId: "b", pinnedAt: now - TTL * 1000 - 1 }],
    ]);
    saveSticky(map, TTL, now);
    const raw = JSON.parse(readFileSync(stickyFilePath(), "utf8")) as any;
    expect(Object.keys(raw.pins)).toEqual(["fresh"]);
  });

  it("load 时丢掉已过期的条目", () => {
    const now = 10_000_000;
    writeFileSync(stickyFilePath(), JSON.stringify({
      version: 1,
      savedAt: now,
      pins: {
        fresh: { instanceId: "a", pinnedAt: now - 1000 },
        stale: { instanceId: "b", pinnedAt: now - TTL * 1000 - 1 },
      },
    }));
    const back = loadSticky(TTL, now);
    expect(back.size).toBe(1);
    expect(back.has("fresh")).toBe(true);
  });
});

describe("sticky 落盘：坏数据不崩、不静默", () => {
  it("JSON 坏了 → 空 Map（不抛）", () => {
    writeFileSync(stickyFilePath(), "{ this is not json");
    expect(loadSticky(TTL).size).toBe(0);
  });

  it("缺 pins 字段 → 空 Map", () => {
    writeFileSync(stickyFilePath(), JSON.stringify({ version: 1, savedAt: 1 }));
    expect(loadSticky(TTL).size).toBe(0);
  });

  it("形状非法的条目被丢掉，合法的留下", () => {
    writeFileSync(stickyFilePath(), JSON.stringify({
      version: 1,
      savedAt: 1000,
      pins: {
        good: { instanceId: "a", pinnedAt: 1000 },
        noId: { pinnedAt: 1000 },
        emptyId: { instanceId: "", pinnedAt: 1000 },
        badAt: { instanceId: "c", pinnedAt: "yesterday" },
        nullish: null,
      },
    }));
    const back = loadSticky(TTL, 1000);
    expect([...back.keys()]).toEqual(["good"]);
  });
});

describe("flushSticky：按版本号节流", () => {
  it("版本没变 → 不写盘", () => {
    const map = new Map<string, StickyEntry>([["s", { instanceId: "a", pinnedAt: 1 }]]);
    let rev = 0;
    bindStickySource(() => map, () => rev, TTL);

    expect(flushSticky()).toBe(true);   // 首次（lastSaved=-1）必写
    expect(flushSticky()).toBe(false);  // 版本没变 → 跳过
  });

  it("版本变了 → 写盘", () => {
    const map = new Map<string, StickyEntry>([["s", { instanceId: "a", pinnedAt: 1 }]]);
    let rev = 0;
    bindStickySource(() => map, () => rev, TTL);
    flushSticky();
    rev++;
    expect(flushSticky()).toBe(true);
  });

  it("force = 不管版本都写（退出信号用）", () => {
    const map = new Map<string, StickyEntry>([["s", { instanceId: "a", pinnedAt: 1 }]]);
    bindStickySource(() => map, () => 0, TTL);
    flushSticky();
    expect(flushSticky()).toBe(false);
    expect(flushSticky(true)).toBe(true);
  });

  it("没绑定 Gateway → 不写也不崩", () => {
    resetStickyBinding();
    expect(flushSticky()).toBe(false);
    expect(flushSticky(true)).toBe(false);
    expect(existsSync(stickyFilePath())).toBe(false);
  });
});

describe("Gateway.stickyVersion：落盘节流靠它", () => {
  const insts: InstanceConfig[] = [
    { id: "a", template: "t", name: "a", enabled: true, proxy: "" },
    { id: "b", template: "t", name: "b", enabled: true, proxy: "" },
  ];

  it("新 pin 会让版本号涨", () => {
    const g = new Gateway("sticky", 100);
    const v0 = g.stickyVersion;
    g.select("s", insts);
    expect(g.stickyVersion).toBeGreaterThan(v0);
  });

  it("命中续期也会涨（pinnedAt 变了就得落盘）", () => {
    const g = new Gateway("sticky", 100);
    g.select("s", insts);
    const v1 = g.stickyVersion;
    g.select("s", insts);
    expect(g.stickyVersion).toBeGreaterThan(v1);
  });

  it("标 pin 失败也会涨", () => {
    const g = new Gateway("sticky", 100);
    const inst = g.select("s", insts)!;
    const v1 = g.stickyVersion;
    g.fail("s", inst.id);
    expect(g.stickyVersion).toBeGreaterThan(v1);
  });

  it("selectRoundRobin 不改版本号（内部通道不该触发写盘）", () => {
    const g = new Gateway("sticky", 100);
    g.select("s", insts);
    const v = g.stickyVersion;
    for (let i = 0; i < 5; i++) g.selectRoundRobin(insts);
    expect(g.stickyVersion).toBe(v);
  });
});

describe("sticky 落盘总开关（默认只留内存）", () => {
  it("setStickyPersistEnabled(false) 后 flushSticky 不写盘；重新打开后恢复", () => {
    const f = join(mkdtempSync(join(tmpdir(), "myrelay-sticky-gate-")), "sticky.json");
    __setStickyFilePath(f);
    try {
      const g = new Gateway("sticky", 100);
      const testInsts: InstanceConfig[] = [
        { id: "a", template: "t", enabled: true },
        { id: "b", template: "t", enabled: true },
      ];
      g.select("s", testInsts);
      bindStickySource(() => g.stickyMap, () => g.stickyVersion, 86400);
      setStickyPersistEnabled(false);
      expect(flushSticky(true)).toBe(false);
      expect(existsSync(f)).toBe(false);
      setStickyPersistEnabled(true);
      expect(flushSticky(true)).toBe(true);
      expect(existsSync(f)).toBe(true);
    } finally {
      setStickyPersistEnabled(true);
      __setStickyFilePath(null);
      resetStickyBinding();
    }
  });

  it("DEFAULT_STICKY_CONFIG.persist 默认 false", () => {
    expect(DEFAULT_STICKY_CONFIG.persist).toBe(false);
  });
});
