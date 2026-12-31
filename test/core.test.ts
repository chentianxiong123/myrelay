import { describe, it, expect, beforeEach } from "bun:test";
import { getRotatedModels, resetComboRotation, __testableState } from "../src/rotation.ts";
import { wireBody, OVERRIDE, USER_REINFORCE } from "../src/opencode/wire.ts";
import { readFileSync } from "node:fs";

beforeEach(() => {
  resetComboRotation();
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

import { buildChatBody as cliBuildChatBody, buildRequestHeaders as cliBuildHeaders, buildRequestHeadersV1 as cliBuildHeadersV1, createIdentityFromSeed as cliIdentity } from "../src/opencode/cli/request.ts";
import { newMessageID } from "../src/opencode/cli/identity.ts";
import { resolveOpenCodeTier } from "../src/providers/opencodezen.ts";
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
  it("剥离易变 <total_tokens> 计数块，保持前缀缓存稳定", () => {
    const out = cliBuildChatBody({
      model: "deepseek-v4.1-flash-free",
      messages: [
        { role: "user", content: "<total_tokens>12345 tokens left</total_tokens>\n\n你好" },
        { role: "system", content: "ctx <total_tokens>999 tokens left</total_tokens>" },
      ],
    } as any).body as any;
    const joined = out.messages.map((m: any) => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n");
    expect(joined).not.toContain("<total_tokens>");
    expect(joined).toContain("你好");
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
    expect(h["x-session-affinity"]).toBe(h["x-opencode-session"]);
    expect(h["x-opencode-project"]).toMatch(/^[0-9a-f]{40}$/);
    expect(h["x-opencode-request"]).toBeUndefined();
    expect(h["traceparent"]).toMatch(/^00-/);
    expect(h["b3"]).toBeTruthy();
  });
  it("最新对齐：同 seed session 稳定；projectID 每次新随机 40hex", () => {
    const a = cliIdentity("same-conversation", { client: "cli", version: "2.1.4" });
    const b = cliIdentity("same-conversation", { client: "cli", version: "2.1.4" });
    expect(a.sessionID).toBe(b.sessionID);
    expect(a.projectID).toMatch(/^[0-9a-f]{40}$/);
    expect(b.projectID).toMatch(/^[0-9a-f]{40}$/);
    expect(a.projectID).not.toBe(b.projectID);
  });
  it("最新对齐：v2 头区分 parent/root 与 child session", () => {
    const base = cliIdentity("conv", { client: "cli", version: "2.1.4" });
    const id = cliIdentity("conv", {
      client: "cli", version: "2.1.4",
      parentSessionID: "ses_parent",
      childSessionID: "ses_child",
    });
    const h = cliBuildHeaders({ apiKey: "public", identity: id, json: true });
    expect(h["x-opencode-session"]).toBe("ses_parent");
    expect(h["x-session-affinity"]).toBe("ses_parent");
    expect(h["x-session-id"]).toBe("ses_parent");
    expect(h["x-opencode-session-id"]).toBe("ses_child");
    expect(h["x-parent-session-id"]).toBe("ses_parent");
    expect(id.projectID).not.toBe(base.projectID);
  });
});


describe("opencode Zen v1 lane（/zen）对齐", () => {
  it("resolveOpenCodeTier：裸 key / zen: 走 Zen，public/空走匿名", () => {
    expect(resolveOpenCodeTier("")).toEqual({ zen: false, apiKey: "public" });
    expect(resolveOpenCodeTier("public")).toEqual({ zen: false, apiKey: "public" });
    expect(resolveOpenCodeTier("zen:oc_sk_1234567890abcdef")).toEqual({ zen: true, apiKey: "oc_sk_1234567890abcdef" });
    expect(resolveOpenCodeTier("oc_sk_1234567890abcdef")).toEqual({ zen: true, apiKey: "oc_sk_1234567890abcdef" });
    expect(resolveOpenCodeTier("not-a-key")).toEqual({ zen: false, apiKey: "public" });
  });
  it("v1 body：官方 1.x 完整 prompt + 11 件官方工具，不强制 32000 max_completion_tokens", () => {
    const out = cliBuildChatBody({
      model: "deepseek-v4.1-flash-free",
      messages: [{ role: "user", content: "hi" }],
    } as any, { v1: true }).body as any;
    expect(out.messages[0].role).toBe("system");
    expect(out.messages[0].content).toContain("You are opencode, an interactive CLI tool");
    const names = (out.tools as any[]).map((t: any) => t.function.name);
    expect(names).toContain("bash");
    expect(names).toContain("todowrite");
    expect(names.length).toBe(11);
    expect(out.max_completion_tokens).toBeUndefined();
    expect(out.stream).toBe(true);
  });
  it("v1 头：UA 是 AI SDK/1.19.3，带 x-opencode-request（msg_ 升序形状），无 x-session-affinity", () => {
    const id = cliIdentity("conv", { client: "cli", version: "1.19.3" });
    const mid = newMessageID();
    expect(mid).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    const h = cliBuildHeadersV1({ apiKey: "oc_sk_test", identity: id, messageID: mid, json: true });
    expect(h["user-agent"]).toContain("opencode/1.19.3 ai-sdk/provider-utils/4.0.23 runtime/bun/1.3.14");
    expect(h["x-opencode-request"]).toBe(mid);
    expect(h["x-session-affinity"]).toBeUndefined();
    expect(h["x-opencode-session"]).toBe(h["x-opencode-session-id"]);
    expect(h["x-opencode-project"]).toMatch(/^[0-9a-f]{40}$/);
  });
});
