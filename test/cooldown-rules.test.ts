import { describe, expect, it } from "bun:test";
import { Gateway } from "../src/gateway.ts";
import { normalizeCooldownRules } from "../src/config.ts";
import type { CooldownRule, InstanceConfig } from "../src/config.ts";

const insts: InstanceConfig[] = [
  { id: "a", template: "opencodezen", name: "a", enabled: true },
  { id: "b", template: "opencodezen", name: "b", enabled: true },
];

/** 冷却剩余毫秒 */
const leftMs = (g: Gateway, id: string): number => g.status().health[id]?.cooldownLeftMs ?? 0;

/** 断言剩余冷却在 [expected-50, expected] 区间（Date.now() 有毫秒级漂移） */
const expectCooldown = (g: Gateway, id: string, expected: number): void => {
  const left = leftMs(g, id);
  expect(left).toBeGreaterThan(expected - 50);
  expect(left).toBeLessThanOrEqual(expected);
};

describe("冷却规则链：状态码匹配", () => {
  it("命中状态码规则 → 用规则指定的冷却时长", () => {
    const rules: CooldownRule[] = [{ name: "限流", status: [429], cooldownMs: 120000 }];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 429);
    // 规则给的是固定 120000（无 strategy → 沿用 linear：120000*(1+1)=240000）
    expectCooldown(g, "a", 240000);
  });

  it("规则指定 fixed 策略 → 不随失败次数增长", () => {
    const rules: CooldownRule[] = [{ name: "限流", status: [429], cooldownMs: 120000, strategy: "fixed" }];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 429);
    g.fail("s", "a", 429);
    expectCooldown(g, "a", 120000);
  });

  it("状态码不匹配 → 走默认退避（配额类用 quotaCooldownMs）", () => {
    const rules: CooldownRule[] = [{ name: "限流", status: [429], cooldownMs: 120000 }];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 500);
    // 未命中规则 → 默认 base=30000, linear → 30000*(1+1)=60000
    expectCooldown(g, "a", 60000);
  });

  it("无规则配置 → 行为与原来一致（429 走配额冷却）", () => {
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, []);
    g.fail("s", "a", 429);
    expectCooldown(g, "a", 600000); // 300000*(1+1)
  });
});

describe("冷却规则链：关键词匹配", () => {
  it("错误文本命中关键词 → 规则生效", () => {
    const rules: CooldownRule[] = [
      { name: "余额不足", keywords: ["insufficient balance"], cooldownMs: 3600000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 400, undefined, undefined, '{"error":"insufficient balance"}');
    expectCooldown(g, "a", 3600000);
  });

  it("关键词匹配大小写不敏感", () => {
    const rules: CooldownRule[] = [
      { name: "余额不足", keywords: ["insufficient_balance"], cooldownMs: 60000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 400, undefined, undefined, '{"error":"INSUFFICIENT_BALANCE"}');
    expectCooldown(g, "a", 60000);
  });

  it("分隔符归一化：下划线/空格/连字符视为等价", () => {
    // 用户配 invalid_api_key，应能命中上游的 "invalid api key" 与 "Invalid-API-Key"
    const rules: CooldownRule[] = [
      { name: "无效key", keywords: ["invalid_api_key"], cooldownMs: 60000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 401, undefined, undefined, '{"error":{"message":"invalid api key"}}');
    expectCooldown(g, "a", 60000);
  });

  it("分隔符归一化：连字符与大小写混合也能命中", () => {
    const rules: CooldownRule[] = [
      { name: "无效key", keywords: ["invalid_api_key"], cooldownMs: 60000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 401, undefined, undefined, '{"error":{"message":"Invalid-API-Key"}}');
    expectCooldown(g, "a", 60000);
  });

  it("错误文本不含关键词 → 不命中该规则", () => {
    const rules: CooldownRule[] = [
      { name: "余额不足", keywords: ["insufficient balance"], cooldownMs: 3600000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 400, undefined, undefined, '{"error":"something else"}');
    expectCooldown(g, "a", 60000); // 默认退避
  });

  it("状态码 + 关键词同时配置 → 两个条件都满足才命中（与关系）", () => {
    const rules: CooldownRule[] = [
      { name: "401无效key", status: [401], keywords: ["invalid_api_key"], cooldownMs: 3600000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    // 状态码对但文本不对 → 不命中
    g.fail("s", "a", 401, undefined, undefined, "other error");
    expectCooldown(g, "a", 60000);
    // 文本对但状态码不对 → 不命中
    g.fail("s", "b", 500, undefined, undefined, "invalid_api_key");
    expectCooldown(g, "b", 60000);
  });
});

describe("冷却规则链：连续失败阈值", () => {
  it("未达 minFails → 不命中；达到后命中", () => {
    const rules: CooldownRule[] = [{ name: "连续失败", minFails: 3, cooldownMs: 600000, strategy: "fixed" }];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 502);
    expectCooldown(g, "a", 60000); // 第1次：默认退避
    g.fail("s", "a", 502);
    expectCooldown(g, "a", 90000); // 第2次：默认 linear
    g.fail("s", "a", 502);
    expectCooldown(g, "a", 600000); // 第3次：命中规则
  });
});

describe("冷却规则链：永久隔离（ban）", () => {
  it("命中 ban → 实例被排除出健康集合", () => {
    const rules: CooldownRule[] = [{ name: "无效key", status: [401], action: "ban" }];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 401);
    expect(g.healthy(insts).map(i => i.id)).not.toContain("a");
    expect(g.healthy(insts).map(i => i.id)).toContain("b");
  });

  it("ban 状态在 status() 里可见，带规则名", () => {
    const rules: CooldownRule[] = [{ name: "无效key", status: [401], action: "ban" }];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 401);
    expect(g.status().health.a?.banned).toBe(true);
    expect(g.status().health.a?.banRule).toBe("无效key");
  });

  it("成功不会解除 ban（隔离需人工处理）", () => {
    const rules: CooldownRule[] = [{ name: "无效key", status: [401], action: "ban" }];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 401);
    g.ok("a");
    expect(g.status().health.a?.banned).toBe(true);
    expect(g.healthy(insts).map(i => i.id)).not.toContain("a");
  });

  it("unban() → 解除隔离，重新进入健康集合", () => {
    const rules: CooldownRule[] = [{ name: "无效key", status: [401], action: "ban" }];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 401);
    g.unban("a");
    expect(g.status().health.a?.banned).toBeUndefined();
    expect(g.healthy(insts).map(i => i.id)).toContain("a");
  });

  it("onBan 回调被调用（供外部持久化）", () => {
    const rules: CooldownRule[] = [{ name: "无效key", status: [401], action: "ban" }];
    const calls: Array<[string, string]> = [];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules, (id, rule) => {
      calls.push([id, rule]);
    });
    g.fail("s", "a", 401);
    expect(calls).toEqual([["a", "无效key"]]);
  });

  it("实例配置里的 banned=true → 不参与路由（持久化隔离，重启仍生效）", () => {
    const g = new Gateway("sticky", 30000);
    const bannedInsts: InstanceConfig[] = [
      { id: "a", template: "opencodezen", enabled: true, banned: true },
      { id: "b", template: "opencodezen", enabled: true },
    ];
    expect(g.healthy(bannedInsts).map(i => i.id)).toEqual(["b"]);
  });
});

describe("冷却规则链：顺序", () => {
  it("首个命中的规则生效（后面的不再看）", () => {
    const rules: CooldownRule[] = [
      { name: "第一", status: [429], cooldownMs: 10000, strategy: "fixed" },
      { name: "第二", status: [429], cooldownMs: 999999, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 429);
    expectCooldown(g, "a", 10000);
  });

  it("前面的规则条件不满足 → 继续匹配后面的", () => {
    const rules: CooldownRule[] = [
      { name: "要关键词", status: [429], keywords: ["rate_limit"], cooldownMs: 10000, strategy: "fixed" },
      { name: "兜底429", status: [429], cooldownMs: 20000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 429, undefined, undefined, "some other error");
    expectCooldown(g, "a", 20000);
  });
});

describe("冷却规则装载校验", () => {
  it("无任何匹配条件的规则被丢弃（避免误伤）", () => {
    const out = normalizeCooldownRules([{ name: "空规则", cooldownMs: 1000 }]);
    expect(out.length).toBe(0);
  });

  it("非法状态码被过滤，全非法则丢弃该规则", () => {
    const out = normalizeCooldownRules([{ name: "坏状态码", status: [99, 700] }]);
    expect(out.length).toBe(0);
  });

  it("关键词统一转小写并归一化分隔符，保留顺序", () => {
    const out = normalizeCooldownRules([{ name: "k", keywords: ["Invalid_Key", "QUOTA"], cooldownMs: 1000 }]);
    expect(out[0].keywords).toEqual(["invalid key", "quota"]);
  });

  it("非数组输入 → 空规则链", () => {
    expect(normalizeCooldownRules(undefined).length).toBe(0);
    expect(normalizeCooldownRules("nope").length).toBe(0);
  });

  it("保留 rule 顺序（首个命中即用依赖顺序）", () => {
    const out = normalizeCooldownRules([
      { name: "first", status: [429] },
      { name: "second", status: [500] },
    ]);
    expect(out.map(r => r.name)).toEqual(["first", "second"]);
  });

  it("templates 去空白去重后保留", () => {
    const out = normalizeCooldownRules([{ name: "k", templates: [" opencodezen ", "agnes", "opencodezen"], status: [429] }]);
    expect(out[0].templates).toEqual(["opencodezen", "agnes"]);
  });

  it("只填 templates 也算有效条件（该模板任何失败都命中）", () => {
    const out = normalizeCooldownRules([{ name: "k", templates: ["agnes"], cooldownMs: 1000 }]);
    expect(out.length).toBe(1);
  });
});

describe("冷却规则链：模板限定", () => {
  const mixed: InstanceConfig[] = [
    { id: "a", template: "opencodezen", name: "a", enabled: true },
    { id: "z", template: "agnes", name: "z", enabled: true },
  ];

  it("规则限定模板 → 只有该模板命中，其它模板走默认退避", () => {
    const rules: CooldownRule[] = [
      { name: "opencodezen 429 冻结24h", templates: ["opencodezen"], status: [429], cooldownMs: 86400000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 429, mixed, undefined, "rate limited");
    expectCooldown(g, "a", 86400000);
    // agnes 不在这条规则范围内 → 走默认配额退避
    g.fail("s", "z", 429, mixed, undefined, "rate limited");
    expectCooldown(g, "z", 600000);
  });

  it("模板限定 + 状态码：状态码不匹配则整条规则不命中", () => {
    const rules: CooldownRule[] = [
      { name: "opencodezen 429 冻结24h", templates: ["opencodezen"], status: [429], cooldownMs: 86400000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 500, mixed, undefined, "boom");
    expectCooldown(g, "a", 60000);
  });

  it("模板限定但未传实例配置 → 规则不命中（无从判断模板）", () => {
    const rules: CooldownRule[] = [
      { name: "opencodezen 429 冻结24h", templates: ["opencodezen"], status: [429], cooldownMs: 86400000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "a", 429);
    expectCooldown(g, "a", 600000);
  });

  it("多条规则按顺序：模板限定的规则不挡其它模板的后续规则", () => {
    const rules: CooldownRule[] = [
      { name: "仅 opencodezen", templates: ["opencodezen"], status: [429], cooldownMs: 86400000, strategy: "fixed" },
      { name: "通用限流", status: [429], cooldownMs: 120000, strategy: "fixed" },
    ];
    const g = new Gateway("sticky", 30000, undefined, undefined, 300000, "linear", 1800000, rules);
    g.fail("s", "z", 429, mixed, undefined, "rate limited");
    expectCooldown(g, "z", 120000);
  });
});
