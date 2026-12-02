import { describe, expect, it } from "bun:test";
import { countDistinctModels } from "../src/server.ts";

describe("面板模型计数", () => {
  it("默认模板的裸名别名不重复计数", () => {
    const models = [
      { id: "opencodezen/big-pickle", owned_by: "opencodezen" },
      { id: "big-pickle", owned_by: "opencodezen" },
      { id: "opencodezen/iceman-free", owned_by: "opencodezen" },
      { id: "iceman-free", owned_by: "opencodezen" },
    ];
    expect(countDistinctModels(models)).toBe(2);
  });

  it("不同模板的同名模型分别计数", () => {
    const models = [
      { id: "opencodezen/gpt-4", owned_by: "opencodezen" },
      { id: "deepseek/gpt-4", owned_by: "deepseek" },
    ];
    expect(countDistinctModels(models)).toBe(2);
  });

  it("无别名时按条目数算", () => {
    const models = [
      { id: "cloudflare/@cf/openai/gpt-oss-120b", owned_by: "cloudflare" },
      { id: "qoder/model-a", owned_by: "qoder" },
    ];
    expect(countDistinctModels(models)).toBe(2);
  });

  it("空列表为 0", () => {
    expect(countDistinctModels([])).toBe(0);
  });
});
