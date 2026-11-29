import { describe, it, expect, beforeEach } from "bun:test";
import { getRotatedModels, resetComboRotation, __testableState } from "../src/rotation.ts";
import {
  mintSession,
  resolveSessionIdentity,
  clearSessionStores,
} from "../src/session.ts";

beforeEach(() => {
  resetComboRotation();
  clearSessionStores();
});

describe("rotation: 黏性轮换", () => {
  it("stickyLimit=1 → 每次请求都前进（纯 round-robin）", () => {
    const models = ["a", "b", "c"];
    const first = getRotatedModels(models, "k1", "round-robin", 1);
    const second = getRotatedModels(models, "k1", "round-robin", 1);
    const third = getRotatedModels(models, "k1", "round-robin", 1);
    expect(first[0]).toBe("a");
    expect(second[0]).toBe("b");
    expect(third[0]).toBe("c");
  });

  it("stickyLimit=3 → 同一模型扛 3 个请求才轮换", () => {
    const models = ["a", "b"];
    const got = [1, 2, 3, 4].map(() => getRotatedModels(models, "k2", "round-robin", 3)[0]);
    expect(got).toEqual(["a", "a", "a", "b"]);
  });

  it("单模型 → 不轮换", () => {
    expect(getRotatedModels(["only"], "k3", "round-robin", 1)[0]).toBe("only");
  });

  it("strategy=fallback → 顺序原样不动", () => {
    const models = ["a", "b", "c"];
    for (let i = 0; i < 5; i++) expect(getRotatedModels(models, "k4", "fallback", 1)[0]).toBe("a");
  });

  it("不同 comboName 各自独立计数", () => {
    const models = ["a", "b", "c"];
    getRotatedModels(models, "comboX", "round-robin", 1);
    getRotatedModels(models, "comboX", "round-robin", 1);
    // comboY 应从 0 开始
    expect(getRotatedModels(models, "comboY", "round-robin", 1)[0]).toBe("a");
    // comboX 已推进到 c
    expect(getRotatedModels(models, "comboX", "round-robin", 1)[0]).toBe("c");
  });

  it("状态可查（调试用）", () => {
    getRotatedModels(["a", "b"], "k5", "round-robin", 5);
    const s = __testableState().get("k5");
    expect(s).toBeDefined();
    expect(s?.consecutiveUseCount).toBe(1);
  });
});

describe("session: 铸造形状", () => {
  it("ses_ + 12 hex + 14 base62，与 OpenCode CLI 同款", () => {
    for (let i = 0; i < 50; i++) {
      expect(mintSession()).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    }
  });
});

describe("session: 4 级身份优先级", () => {
  it("① 客户端自带 session 优先（Claude Code header）", () => {
    const r = resolveSessionIdentity({
      headers: { "x-claude-code-session-id": "abc-123" },
      body: {},
      connectionId: "conn-1",
    });
    expect(r.source).toBe("client");
    expect(r.sessionId).toBe("claude:abc-123");
  });

  it("② assistant 累积文本 ≥50 字符 → 按哈希稳定复用", () => {
    const long = "x".repeat(60);
    const a = resolveSessionIdentity({
      body: { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: long }] },
    });
    const b = resolveSessionIdentity({
      body: { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: long }] },
    });
    expect(a.source).toBe("assistant");
    expect(a.sessionId).toBe(b.sessionId); // 同一文本 → 同一 session
  });

  it("② 首条 user prompt 相同但 assistant 不同 → 不撞车", () => {
    const a = resolveSessionIdentity({
      body: { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "y".repeat(60) }] },
    });
    const b = resolveSessionIdentity({
      body: { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "z".repeat(60) }] },
    });
    expect(a.sessionId).not.toBe(b.sessionId);
  });

  it("③ workspaceId 兜底", () => {
    const r = resolveSessionIdentity({ body: {}, workspaceId: "ws-9" });
    expect(r.source).toBe("workspace");
    expect(r.sessionId).toBe("ws-9");
  });

  it("④ 按连接稳定：同 connectionId 进程内不变", () => {
    const a = resolveSessionIdentity({ body: {}, connectionId: "conn-42" });
    const b = resolveSessionIdentity({ body: {}, connectionId: "conn-42" });
    expect(a.source).toBe("connection");
    expect(a.sessionId).toBe(b.sessionId);
  });

  it("④ 不同 connectionId → 不同 session", () => {
    const a = resolveSessionIdentity({ body: {}, connectionId: "c1" });
    const b = resolveSessionIdentity({ body: {}, connectionId: "c2" });
    expect(a.sessionId).not.toBe(b.sessionId);
  });
});