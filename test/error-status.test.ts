import { describe, expect, it } from "bun:test";
import { normalizeErrorStatusMap } from "../src/config.ts";
import { publicStatus } from "../src/server.ts";

describe("errorStatusMap 归一化", () => {
  it("缺失/非法 → 空表（不改写）", () => {
    expect(normalizeErrorStatusMap(undefined)).toEqual({});
    expect(normalizeErrorStatusMap(null)).toEqual({});
    expect(normalizeErrorStatusMap("oops")).toEqual({});
    expect(normalizeErrorStatusMap({ "429": 200 })).toEqual({}); // 目标必须是错误码
    expect(normalizeErrorStatusMap({ "200": 503 })).toEqual({}); // 源必须是错误码
    expect(normalizeErrorStatusMap({ "abc": 503 })).toEqual({});
    expect(normalizeErrorStatusMap({ "429": "x" })).toEqual({});
  });

  it("接受 4xx/5xx → 4xx/5xx 字符串数字", () => {
    expect(normalizeErrorStatusMap({ "429": 503 })).toEqual({ "429": 503 });
    expect(normalizeErrorStatusMap(JSON.parse('{"402":503,"403":502}'))).toEqual({ "402": 503, "403": 502 });
    expect(normalizeErrorStatusMap({ "500": 502 })).toEqual({ "500": 502 });
  });
});

describe("publicStatus 对外改写", () => {
  it("空表 / 无映射 → 原样透传", () => {
    expect(publicStatus(429)).toBe(429);
    expect(publicStatus(429, {})).toBe(429);
    expect(publicStatus(200, { "429": 503 })).toBe(200);
    expect(publicStatus(502, { "429": 503 })).toBe(502);
  });

  it("命中映射 → 改对外码，原始码仍可用于内部记账", () => {
    const map = { "429": 503 };
    expect(publicStatus(429, map)).toBe(503);
    expect(publicStatus(429, map)).toBe(503);
  });
});
