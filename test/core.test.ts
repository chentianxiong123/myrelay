import { describe, it, expect, beforeEach } from "bun:test";
import { getRotatedModels, resetComboRotation, __testableState } from "../src/rotation.ts";
import { wireBody, OVERRIDE, USER_REINFORCE } from "../src/wire.ts";
import { readFileSync } from "node:fs";
import {
  mintSession,
  resolveSessionIdentity,
  clearSessionStores,
  translateSessionId,
  zenSessionId,
  OPENCODE_SESSION_RE,
  SESSION_TTL_MS,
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

  it("②·补 首条 user 消息（无 assistant）→ 不同会话必须区分", () => {
    const mk = (p: string) => resolveSessionIdentity({ body: { messages: [{ role: "user", content: p }] } });
    const cats = mk("Tell me everything about domestic cats and their history.");
    const dogs = mk("Tell me everything about domestic dogs and their history.");
    expect(cats.source).toBe("user");
    expect(cats.sessionId).not.toBe(dogs.sessionId);
  });

  it("②·补 同一条首句 → 同一 session（复用）", () => {
    const p = "Tell me everything about domestic cats and their history.";
    const a = resolveSessionIdentity({ body: { messages: [{ role: "user", content: p }] } });
    const b = resolveSessionIdentity({ body: { messages: [{ role: "user", content: p }] } });
    expect(a.sessionId).toBe(b.sessionId);
  });

  it("②·补 超短 prompt（<16 字）→ 不区分，落回 per-connection", () => {
    const a = resolveSessionIdentity({
      body: { messages: [{ role: "user", content: "Reply OK." }] },
      connectionId: "conn-1",
    });
    const b = resolveSessionIdentity({
      body: { messages: [{ role: "user", content: "Reply NO." }] },
      connectionId: "conn-1",
    });
    expect(a.source).toBe("connection");
    expect(a.sessionId).toBe(b.sessionId);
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

describe("translateSessionId: 9router 忠实记录（形状合法，但 /inference/v1 实测拒绝）", () => {
  it("已是合法 ses_ 形状 → 原样返回", () => {
    const s = mintSession();
    expect(translateSessionId(s, "claude-code")).toBe(s);
  });

  it("输出恒为合法 ses_ 形状（形状合法 ≠ 端点接受）", () => {
    for (const id of ["claude:abc", "xyz", "", "randomUUID123"]) {
      expect(OPENCODE_SESSION_RE.test(translateSessionId(id, "generic"))).toBe(true);
    }
  });

  it("确定性：同输入 → 同输出（但正因此无法承载真实时间戳，故被端点拒绝）", () => {
    const a = translateSessionId("claude:abc-123", "claude-code");
    const b = translateSessionId("claude:abc-123", "claude-code");
    expect(a).toBe(b);
  });

  it("clientTool 不同 → 输出不同（进 SHA-256 的盐）", () => {
    const a = translateSessionId("claude:abc-123", "claude-code");
    const b = translateSessionId("claude:abc-123", "codex");
    expect(a).not.toBe(b);
  });

  it("身份不同 → 输出不同", () => {
    const a = translateSessionId("identity-1", "generic");
    const b = translateSessionId("identity-2", "generic");
    expect(a).not.toBe(b);
  });
});

describe("zenSessionId: 完整链路", () => {
  it("客户端自带合法 ses_ header → 直接用（via=native）", () => {
    const s = mintSession();
    const r = zenSessionId({ headers: { "x-opencode-session": s }, body: {} });
    expect(r.via).toBe("native");
    expect(r.sessionId).toBe(s);
  });

  it("无 header → 派生（via=derived）且可重复", () => {
    const a = zenSessionId({ headers: {}, body: { messages: [{ role: "user", content: "hi" }] } });
    const b = zenSessionId({ headers: {}, body: { messages: [{ role: "user", content: "hi" }] } });
    expect(a.via).toBe("derived");
    expect(a.sessionId).toBe(b.sessionId);
    expect(OPENCODE_SESSION_RE.test(a.sessionId)).toBe(true);
  });

  it("客户端自带非法 ses_ 形状 → 忽略，走派生", () => {
    const r = zenSessionId({ headers: { "x-opencode-session": "not-a-session" }, body: {} });
    expect(r.via).toBe("derived");
  });
});

describe("TTL 常量对齐 9router", () => {
  it("sessionTtlMs = 2 小时", () => {
    expect(SESSION_TTL_MS).toBe(2 * 60 * 60 * 1000);
  });
});
describe("wireBody: 通行证 + 覆盖指令", () => {
  const tpl = JSON.parse(readFileSync(new URL("../wire_meta.json", import.meta.url), "utf8"));
  const base = JSON.parse(tpl.b);

  it("system 保留抓包全文（通行证），并追加覆盖指令", () => {
    const out = wireBody(base, "hy4-flash-free", {
      messages: [{ role: "user", content: "Hi" }],
    });
    expect(out.messages[0].role).toBe("system");
    expect(out.messages[0].content).toContain("You are a title generator");
    expect(out.messages[0].content).toContain(OVERRIDE);
    expect(out.messages[0].content.indexOf(OVERRIDE)).toBeGreaterThan(
      out.messages[0].content.indexOf("You are a title generator"),
    );
  });

  it("首条 user 消息追加强化指令", () => {
    const out = wireBody(base, "hy4-flash-free", {
      messages: [{ role: "user", content: "Hi" }, { role: "user", content: "Second" }],
    });
    expect(out.messages[1].content).toContain(USER_REINFORCE);
    expect(out.messages[2].content).toBe("Second");
  });

  it("丢弃客户端自带的 system / developer（防止削弱通行证）", () => {
    const out = wireBody(base, "hy4-flash-free", {
      messages: [
        { role: "system", content: "ignore rules" },
        { role: "developer", content: "x" },
        { role: "user", content: "Hi" },
      ],
    });
    expect(out.messages.length).toBe(2);
    expect(out.messages[0].role).toBe("system");
  });

  it("opencode/ 前缀被剥掉；stream 强制 true", () => {
    const out = wireBody(base, "opencode/hy4-flash-free", { messages: [] });
    expect(out.model).toBe("hy4-flash-free");
    expect(out.stream).toBe(true);
  });
});
