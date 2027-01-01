import { describe, expect, it } from "bun:test";
import { CopilotTemplate, __test__ } from "../src/providers/copilot.ts";

function jsonRes(status: number, obj: any) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

const inst: any = { id: "copilot-1", template: "copilot", enabled: true, apiKey: "gho_test_token" };

describe("copilot 纯函数", () => {
  it("extractBaseUrlFromToken：proxy-ep=proxy.x → https://api.x", () => {
    expect(__test__.extractBaseUrlFromToken("tid=1;exp=2;proxy-ep=proxy.individual.githubcopilot.com;sku=x"))
      .toBe("https://api.individual.githubcopilot.com");
    expect(__test__.extractBaseUrlFromToken("tid=1;exp=2;proxy-ep=proxy.copilot.example.com")).toBe("https://api.copilot.example.com");
    expect(__test__.extractBaseUrlFromToken("tid=1;exp=2")).toBe(__test__.DEFAULT_BASE_URL);
  });

  it("normalizeExpiresAt：秒/毫秒都归一成毫秒", () => {
    expect(__test__.normalizeExpiresAt(1900000000)).toBe(1900000000 * 1000);
    expect(__test__.normalizeExpiresAt(1900000000000)).toBe(1900000000000);
    expect(__test__.normalizeExpiresAt("bad")).toBe(0);
  });

  it("isCopilotToken 识别 tid=/proxy-ep=", () => {
    expect(__test__.isCopilotToken("tid=abc;exp=1")).toBe(true);
    expect(__test__.isCopilotToken("gho_xxx")).toBe(false);
  });
});

describe("copilot 调用链（mock）", () => {
  it("换 Copilot token（GET）+ POST /chat/completions，二次复用缓存", async () => {
    __test__.__resetTokenCacheForTest();
    const calls: any[] = [];
    __test__.__setFetch(async (url: string, init: any) => {
      const headers = init?.headers ?? {};
      calls.push({ url, method: init?.method, headers, body: init?.body });
      if (url === "https://api.github.com/copilot_internal/v2/token") {
        expect(headers.authorization).toBe("Bearer gho_test_token");
        expect(headers["user-agent"]).toBe("GitHubCopilotChat/0.58.0");
        return jsonRes(200, {
          token: "tid=1;exp=9999999999;proxy-ep=proxy.test.githubcopilot.com;sku=x",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          endpoints: { api: "https://api.fallback.example.com" },
        });
      }
      if (url === "https://api.test.githubcopilot.com/chat/completions") {
        expect(headers.authorization).toBe("Bearer tid=1;exp=9999999999;proxy-ep=proxy.test.githubcopilot.com;sku=x");
        expect(headers["editor-version"]).toBe("vscode/1.120.0");
        expect(headers["copilot-integration-id"]).toBe("vscode-chat");
        expect(headers["openai-intent"]).toBe("conversation-agent");
        expect(headers["x-github-api-version"]).toBe("2026-06-01");
        expect(headers["x-request-id"]).toMatch(/^req_[0-9a-f]{32}$/);
        const payload = JSON.parse(init.body);
        expect(payload.model).toBe("gpt-5.3-codex");
        expect(payload.messages[0].content).toBe("hi");
        return jsonRes(200, { id: "c1", object: "chat.completion", model: "gpt-5.3-codex", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] });
      }
      throw new Error("unexpected " + url);
    });
    const tpl = new CopilotTemplate({ type: "copilot", models: ["gpt-5.3-codex"] } as any);
    const r = await tpl.chat("gpt-5.3-codex", { messages: [{ role: "user", content: "hi" }] }, undefined, inst);
    expect(r.status).toBe(200);
    expect(r.headers?.["content-type"]).toContain("json");
    expect(JSON.parse(await new Response(r.body).text()).choices[0].message.content).toBe("ok");
    // 第二次不再请求 token
    await tpl.chat("gpt-5.3-codex", { messages: [{ role: "user", content: "hi" }] }, undefined, inst);
    expect(calls.filter((c) => c.url.includes("copilot_internal")).length).toBe(1);
    expect(calls.filter((c) => c.url.endsWith("/chat/completions")).length).toBe(2);
  });

  it("GitHub token 换票失败返回对应状态与错误文本", async () => {
    __test__.__resetTokenCacheForTest();
    __test__. __setFetch(async (url: string) => {
      if (url === "https://api.github.com/copilot_internal/v2/token") {
        return jsonRes(401, { message: "Bad credentials" });
      }
      throw new Error("unexpected " + url);
    });
    const tpl = new CopilotTemplate({ type: "copilot" } as any);
    const r = await tpl.chat("gpt-5.3-codex", { messages: [] }, undefined, { ...inst, apiKey: "gho_bad" });
    expect(r.status).toBe(401);
    expect(r.errorText).toContain("Bad credentials");
  });

  it("缺少 apiKey → 401", async () => {
    const tpl = new CopilotTemplate({ type: "copilot" } as any);
    const r = await tpl.chat("gpt-5.3-codex", { messages: [] }, undefined, { ...inst, apiKey: "" });
    expect(r.status).toBe(401);
  });
});
