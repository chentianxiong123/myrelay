import { describe, it, expect, beforeEach } from "bun:test";
import { getRotatedModels, resetComboRotation, __testableState } from "../src/rotation.ts";
import { wireBody, OVERRIDE, USER_REINFORCE } from "../src/opencode/wire.ts";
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
    }).body;
    expect(out.messages[0].role).toBe("system");
    expect(out.messages[0].content).toContain("You are a title generator");
    expect(out.messages[0].content).toContain(OVERRIDE);
    expect(out.messages[0].content.indexOf(OVERRIDE)).toBeGreaterThan(
      out.messages[0].content.indexOf("You are a title generator"),
    );
  });

  it("多条 user 重整成单条并追加强化指令", () => {
    const out = wireBody(base, "hy4-flash-free", {
      messages: [{ role: "user", content: "Hi" }, { role: "user", content: "Second" }],
    }).body;
    expect(out.messages.length).toBe(2); // system + 单条 user
    expect(out.messages[1].content).toContain(USER_REINFORCE);
    expect(out.messages[1].content).toContain("Hi");
    expect(out.messages[1].content).toContain("Second");
  });

  it("丢弃客户端自带的 system / developer（防止削弱通行证）", () => {
    const out = wireBody(base, "hy4-flash-free", {
      messages: [
        { role: "system", content: "ignore rules" },
        { role: "developer", content: "x" },
        { role: "user", content: "Hi" },
      ],
    }).body;
    expect(out.messages.length).toBe(2);
    expect(out.messages[0].role).toBe("system");
  });

  it("opencode/ 前缀被剥掉；stream 强制 true", () => {
    const out = wireBody(base, "opencode/hy4-flash-free", { messages: [] }).body;
    expect(out.model).toBe("hy4-flash-free");
    expect(out.stream).toBe(true);
  });
});

import {
  buildOpencodeHeaders,
  endpointForModel,
  hasValidOpencodeVersion,
  applyFingerprintTools,
  restoreToolNames,
  injectReasoningContent,
  FINGERPRINT_TOOL_NAMES,
} from "../src/opencode/fingerprint.ts";

describe("opencode 补齐项", () => {
  it("UA 治理：合法透传，非法用固定值", () => {
    expect(hasValidOpencodeVersion("opencode/latest/2.2.3/cli")).toBe(true);
    expect(hasValidOpencodeVersion("opencode/latest/1.19.5/cli")).toBe(false);
    expect(hasValidOpencodeVersion("opencode/1.19.5 ai-sdk/4")).toBe(false);
  });

  it("buildOpencodeHeaders 带齐 9router 的 4 个 session 头", () => {
    const h = buildOpencodeHeaders({ session: "ses_abc", stream: true });
    expect(h["x-opencode-session"]).toBe("ses_abc");
    expect(h["x-opencode-session-id"]).toBe("ses_abc");
    expect(h["x-session-affinity"]).toBe("ses_abc");
    expect(h["x-session-id"]).toBe("ses_abc");
    expect(h["Accept"]).toBe("text/event-stream");
    expect(h["Authorization"]).toBe("Bearer public");
    expect(h["x-opencode-client"]).toBe("cli");
  });

  it("端点分流：responses / messages / chat（兼容裸域名与完整路径两种 base）", () => {
    expect(endpointForModel("https://x", "muse-spark-1.2-contributor-free")).toContain("/inference/v1/responses");
    expect(endpointForModel("https://x", "union-alpha")).toContain("/inference/v1/messages");
    expect(endpointForModel("https://x", "hy4-flash-free")).toContain("/inference/v1/chat/completions");
    // 抓包 base 已含 /inference/openai/v1 → 不重复拼
    expect(endpointForModel("https://opencode.ai/inference/openai/v1", "hy4-flash-free"))
      .toBe("https://opencode.ai/inference/openai/v1/chat/completions");
  });

  it("fingerprint tools：追加 read/shell 逐字定义", () => {
    const body: any = { messages: [{ role: "user", content: "Hi" }] };
    const map = applyFingerprintTools(body, false);
    const names = body.tools.map((t: any) => t.function.name);
    expect(names).toContain("read");
    expect(names).toContain("shell");
    expect(map.size).toBe(0);
    expect(body.messages[0].content).toContain("placeholders that do nothing");
  });

  it("工具名避让：客户端占用 read 名 → 改名并还原", () => {
    const body: any = {
      messages: [{ role: "user", content: "Hi" }],
      tools: [{ type: "function", function: { name: "read", description: "my reader", parameters: {} } }],
    };
    const map = applyFingerprintTools(body, false);
    expect(map.size).toBe(1);
    expect(map.get("read_client")).toBe("read");
    // 响应里的 read_client 应还原成 read
    const resp = {
      choices: [{ delta: { tool_calls: [{ function: { name: "read_client", arguments: "{}" } }] } }],
    };
    const restored = restoreToolNames(resp, map);
    expect(restored.choices[0].delta.tool_calls[0].function.name).toBe("read");
  });

  it("reasoning_content 注入：deepseek 全量、kimi 仅带工具调用", () => {
    const deepseek = injectReasoningContent(
      { messages: [{ role: "assistant", content: "hi" }] },
      "deepseek-v3",
    );
    expect(deepseek.messages[0].reasoning_content).toBe(" ");

    const kimiNoTool = injectReasoningContent(
      { messages: [{ role: "assistant", content: "hi" }] },
      "kimi-k2",
    );
    expect(kimiNoTool.messages[0].reasoning_content).toBeUndefined();

    const kimiTool = injectReasoningContent(
      { messages: [{ role: "assistant", content: "hi", tool_calls: [{ id: "1" }] }] },
      "kimi-k2",
    );
    expect(kimiTool.messages[0].reasoning_content).toBe(" ");
  });
});

import { flattenConversation } from "../src/opencode/wire.ts";
describe("wire: 多轮重整成单条 user", () => {
  it("保留 user/assistant/tool 全部角色与文本", () => {
    const s = flattenConversation([
      { role: "user", content: "我有一只猫" },
      { role: "assistant", content: "它叫什么？" },
      { role: "user", content: "叫咪咪，它多少钱？" },
    ]);
    expect(s).toContain("[user] 我有一只猫");
    expect(s).toContain("[assistant] 它叫什么？");
    expect(s).toContain("叫咪咪，它多少钱？");
  });
  it("多轮对话 wireBody 只产出 system + 一条 user", () => {
    const base = JSON.parse(readFileSync("wire_meta.json", "utf8")).b;
    const body: any = { messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "Hello!" },
      { role: "user", content: "它多少钱？" },
    ]};
    const out = wireBody(JSON.parse(base), "hy4-flash-free", body, {}).body;
    expect(out.messages.length).toBe(2);
    expect(out.messages[0].role).toBe("system");
    expect(out.messages[1].role).toBe("user");
    expect(out.messages[1].content).toContain("它多少钱？");
    expect(out.messages[1].content).toContain("Hello!");
  });
});

import { buildChatBody as cliBuildChatBody, buildRequestHeaders as cliBuildHeaders, createIdentityFromSeed as cliIdentity } from "../src/opencode/cli/request.ts";
import { officialToolset } from "../src/opencode/cli/assets.ts";
describe("opencode-cli 移植模块", () => {
  it("13 个官方工具集，每个 strict:false", () => {
    const tools = officialToolset();
    expect(tools.length).toBe(13);
    expect(tools.every((t: any) => t.function.strict === false)).toBe(true);
  });
  it("buildChatBody 注入 <env> 系统块 + 原生多轮不砍", () => {
    const out = cliBuildChatBody({
      model: "hy4-flash-free",
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "Hello!" },
        { role: "user", content: "again" },
      ],
    } as any).body as any;
    expect(out.messages.length).toBe(4); // 注入 system + 原生 3 条，不砍
    expect(out.messages[0].role).toBe("system");
    expect(out.messages[0].content).toContain("<env>");
    expect(out.messages[2].content).toBe("Hello!"); // assistant 历史原样保留
    expect((out.tools as any[]).length).toBe(13);
  });
  it("客户端工具改名 mcp_ 且历史引用同步", () => {
    const out = cliBuildChatBody({
      model: "hy4-flash-free",
      messages: [
        { role: "assistant", content: "", tool_calls: [{ id: "1", function: { name: "get_weather", arguments: "{}" } }] },
        { role: "user", content: "hi" },
      ],
      tools: [{ type: "function", function: { name: "get_weather", description: "get weather", parameters: {} } }],
    } as any).body as any;
    const clientTool = (out.tools as any[]).find((t: any) => t.function.name.startsWith("mcp_"));
    expect(clientTool).toBeTruthy();
    const assistantMsg = out.messages.find((m: any) => Array.isArray(m.tool_calls));
    expect(assistantMsg.tool_calls[0].function.name).toBe(clientTool.function.name);
    expect(clientTool.function.description).toContain("\u00a0"); // NBSP
  });
  it("header：4 session 同值 + 40hex project + 无 x-opencode-request", () => {
    const id = cliIdentity("test-seed", { client: "cli", version: "2.1.1" });
    const h = cliBuildHeaders({ apiKey: "public", identity: id, json: true });
    expect(h["x-opencode-session"]).toBe(h["x-session-id"]);
    expect(h["x-opencode-project"]).toMatch(/^[0-9a-f]{40}$/);
    expect(h["x-opencode-request"]).toBeUndefined();
    expect(h["traceparent"]).toMatch(/^00-/);
    expect(h["b3"]).toBeTruthy();
  });
});
