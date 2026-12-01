import { describe, expect, it } from "bun:test";
import { DEFAULT_STATS_CONFIG, normalizeStatsConfig } from "../src/config.ts";

describe("stats 配置规范化", () => {
  it("缺失时用默认窗口", () => {
    expect(normalizeStatsConfig()).toEqual(DEFAULT_STATS_CONFIG);
    expect(DEFAULT_STATS_CONFIG).toEqual({ blockCount: 20, blockMinutes: 10 });
  });

  it("接受自定义正整数", () => {
    expect(normalizeStatsConfig({ blockCount: 30, blockMinutes: 5 })).toEqual({ blockCount: 30, blockMinutes: 5 });
  });

  it("非法值回退默认，不把窗口配坏", () => {
    expect(normalizeStatsConfig({ blockCount: 0, blockMinutes: 10 })).toEqual({ blockCount: 20, blockMinutes: 10 });
    expect(normalizeStatsConfig({ blockCount: 12.5, blockMinutes: 0 })).toEqual({ blockCount: 20, blockMinutes: 10 });
    expect(normalizeStatsConfig({ blockCount: -3, blockMinutes: Number.NaN })).toEqual({ blockCount: 20, blockMinutes: 10 });
    expect(normalizeStatsConfig(JSON.parse('{"blockCount":"8","blockMinutes":"1"}'))).toEqual({ blockCount: 8, blockMinutes: 1 });
    expect(normalizeStatsConfig({ blockCount: Number.POSITIVE_INFINITY, blockMinutes: 1 })).toEqual({
      blockCount: 20,
      blockMinutes: 1,
    });
  });
});