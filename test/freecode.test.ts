import { describe, expect, it } from "bun:test";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, verify as cryptoVerify } from "node:crypto";
import { FreecodeTemplate, __test__ } from "../src/providers/freecode.ts";

function mkJwk() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return privateKey.export({ format: "jwk" }) as any;
}
function b64u(b: string | Buffer) { return Buffer.from(b).toString("base64url"); }
function sse(): Response {
  const body = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","usage":{"input_tokens":1,"output_tokens":0}}}',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}',
    'event: message_stop\ndata: {"type":"message_stop"}',
    "",
  ].join("\n\n");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}
function jsonRes(status: number, obj: any) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

const snapshot: any = {
  cpu: { model: "Test CPU", cores: 8, arch: "x64", platform: "linux" },
  machineId: "abcdef0123456789abcdef0123456789",
  network: { macAddresses: ["aa:bb:cc:dd:ee:ff"] },
  os: { hostname: "test-host", platform: "linux", release: "6.1.0", arch: "x64" },
  runtime: { nodeVersion: "v22.20.0", shell: "bash", timezone: "UTC", locale: "en-US" },
  system: { uuid: "", manufacturer: "Dell Inc.", model: "XPS 15 9520" },
};

describe("freecode 纯函数", () => {
  it("机器指纹 strong + base64url 头 + 账号盐派生稳定且不同", () => {
    const id = __test__.computeIdentity(snapshot);
    expect(id.quality).toBe("strong");
    expect(id.fingerprint.length).toBe(43);
    expect(Object.keys(id.components).sort()).toEqual(["cpu", "machine", "network", "os", "runtime", "system"]);
    const h = __test__.identityHeader(id);
    const decoded = JSON.parse(Buffer.from(h, "base64url").toString());
    expect(decoded.v).toBe(1);
    expect(decoded.q).toBe("strong");
    expect(decoded.c.os).toBe(id.components.os);
    const d1 = __test__.deriveSnapshot(snapshot, "salt-A");
    const d2 = __test__.deriveSnapshot(snapshot, "salt-A");
    expect(d1).toEqual(d2);
    expect(d1.machineId).not.toBe(snapshot.machineId);
    expect(d1.network.macAddresses[0]).not.toBe(snapshot.network.macAddresses[0]);
    expect(__test__.computeIdentity(d1).quality).toBe("strong");
    // 无强指纹时，盐派生 synthetic uuid -> strong
    const weak = { ...snapshot, machineId: "", system: { ...snapshot.system, uuid: "" } };
    expect(__test__.computeIdentity(weak).quality).toBe("weak");
    expect(__test__.computeIdentity(__test__.deriveSnapshot(weak, "s")).quality).toBe("strong");
  });

  it("FCV3 / JSON 凭据解析", () => {
    const jwk = mkJwk();
    const payload = b64u(JSON.stringify({ refreshToken: "rt-1", dpopPrivateJwk: jwk }));
    const inst: any = { id: "fc1", template: "freecode" };
    const c1 = __test__.parseFreecodeCredential("fcv3:" + payload, inst)!;
    expect(c1.refreshToken).toBe("rt-1");
    expect(c1.jwk.d).toBe(jwk.d);
    expect(c1.installID).toMatch(/^h1_[0-9a-f]{64}$/);
    const c2 = __test__.parseFreecodeCredential(JSON.stringify({ refresh_token: "rt-2", jwk, device_salt: "salt-X", install_id: "h1_custom" }), inst)!;
    expect(c2.refreshToken).toBe("rt-2");
    expect(c2.deviceSalt).toBe("salt-X");
    expect(c2.installID).toBe("h1_custom");
    expect(__test__.parseFreecodeCredential("bad", inst)).toBeNull();
  });

  it("DPoP ES256 proof 可被公钥验证，access token 带 ath", () => {
    const jwk = mkJwk();
    const proof = __test__.dpopProof(jwk, "POST", "https://api.freecode.sh/x", "at-123", Date.parse("2026-12-31T00:00:00Z"));
    const [h, p, s] = proof.split(".");
    const header = JSON.parse(Buffer.from(h!, "base64url").toString());
    const payload = JSON.parse(Buffer.from(p!, "base64url").toString());
    expect(header.typ).toBe("dpop+jwt");
    expect(header.alg).toBe("ES256");
    expect(header.jwk.d).toBeUndefined();
    expect(payload.htm).toBe("POST");
    expect(payload.htu).toBe("https://api.freecode.sh/x");
    expect(payload.ath).toBe(b64u(createHash("sha256").update("at-123").digest()));
    const pub = createPublicKey({ key: { kty: header.jwk.kty, crv: header.jwk.crv, x: header.jwk.x, y: header.jwk.y }, format: "jwk" } as any);
    const ok = cryptoVerify("sha256", Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: "ieee-p1363" } as any, Buffer.from(s!, "base64url"));
    expect(ok).toBe(true);
  });

  it("OpenAI → Anthropic 请求转换（system/tool/tool_result/相邻合并/首个 assistant 补 user）", () => {
    const payload = __test__.buildFreecodePayload("free", {
      messages: [
        { role: "system", content: "sys" },
        { role: "assistant", content: "early" },
        { role: "user", content: "hi" },
        { role: "user", content: "again" },
        { role: "assistant", content: "", tool_calls: [{ id: "call_1", function: { name: "lookup", arguments: "{\"q\":\"x\"}" } }] },
        { role: "tool", tool_call_id: "call_1", content: "result" },
      ],
      tools: [{ type: "function", function: { name: "lookup", description: "d", parameters: { type: "object" } } }],
      stop: "DONE",
      temperature: 0.2,
    });
    expect(payload.model).toBe("free");
    expect(payload.stream).toBe(true);
    expect(payload.system).toBe("sys");
    expect(payload.max_tokens).toBe(8192);
    expect(payload.stop_sequences).toEqual(["DONE"]);
    expect(payload.temperature).toBe(0.2);
    expect(payload.tools[0].name).toBe("lookup");
    expect(payload.messages[0].role).toBe("user"); // 首个 assistant 前插入 user
    const toolUse = payload.messages.flatMap((m: any) => m.content ?? []).find((b: any) => b && b.type === "tool_use");
    expect(toolUse.name).toBe("lookup");
    expect(toolUse.input).toEqual({ q: "x" });
    const toolRes = payload.messages.find((m: any) => m.role === "user" && m.content.some((b: any) => b.type === "tool_result"));
    expect(toolRes.content[0].tool_use_id).toBe("call_1");
  });
});

describe("freecode 模板调用流程（mock）", () => {
  it("刷新 token → get-session → /messages；DPoP/设备指纹头齐；SSE 转 OpenAI", async () => {
    __test__.__resetCachesForTest();
    const jwk = mkJwk();
    const payload = b64u(JSON.stringify({ refreshToken: "rt-1", dpopPrivateJwk: jwk, deviceSalt: "salt-1" }));
    const calls: any[] = [];
    let tokenCalls = 0, sessionCalls = 0, msgCalls = 0;
    __test__.__setFetch(async (url, init: any) => {
      calls.push({ url, method: init?.method, headers: init?.headers, body: init?.body });
      if (url.endsWith("/api/auth/oauth2/token")) {
        tokenCalls++;
        expect(init.headers.dpop).toBeTruthy();
        return jsonRes(200, { access_token: "at-1", refresh_token: "rt-2", expires_in: 1800 });
      }
      if (url.endsWith("/api/auth/get-session")) {
        sessionCalls++;
        expect(init.headers.authorization).toBe("DPoP at-1");
        expect(init.headers.dpop).toBeTruthy();
        return jsonRes(200, { user: { id: "u1" } });
      }
      if (url.endsWith("/api/workspace/inference/v1/messages")) {
        msgCalls++;
        expect(init.headers.authorization).toBe("DPoP at-1");
        expect(init.headers.dpop).toBeTruthy();
        expect(init.headers["x-freecode-surface"]).toBe("desktop");
        expect(init.headers["x-freecode-installation"]).toMatch(/^h1_/);
        expect(init.headers["x-freecode-machine-identity"]).toBeTruthy();
        expect(init.headers["x-freecode-version"]).toBeTruthy();
        expect(init.headers["x-freecode-conversation"]).toMatch(/^[0-9a-f-]{36}$/);
        expect(init.headers["x-freecode-conversation-created-at"]).toMatch(/^\d+$/);
        const body = JSON.parse(init.body);
        expect(body.model).toBe("free");
        expect(body.stream).toBe(true);
        expect(body.messages[0].content[0].text).toBe("hi");
        return sse();
      }
      throw new Error("unexpected url " + url);
    });
    const inst: any = { id: "fc1", template: "freecode", apiKey: "fcv3:" + payload };
    const tpl = new FreecodeTemplate({ type: "freecode", upstream: "https://api.freecode.sh", models: ["free"] } as any);
    const r1 = await tpl.chat("free", { messages: [{ role: "user", content: "hi" }], stream: true }, { "x-session-id": "sess-A" }, inst);
    expect(r1.status).toBe(200);
    const text1 = await new Response(r1.body).text();
    expect(text1).toContain("Hello");
    expect(text1).toContain("data: [DONE]");
    expect(tokenCalls).toBe(1);
    expect(sessionCalls).toBe(1);
    expect(msgCalls).toBe(1);
    // 第二次请求复用 token / 已登记设备 / 同一会话 uuid
    const r2 = await tpl.chat("free", { messages: [{ role: "user", content: "hi" }], stream: true }, { "x-session-id": "sess-A" }, inst);
    expect(r2.status).toBe(200);
    await new Response(r2.body).text();
    expect(tokenCalls).toBe(1);
    expect(sessionCalls).toBe(1);
    expect(msgCalls).toBe(2);
    const msgCallsList = calls.filter((c) => c.url.endsWith("/messages"));
    expect(msgCallsList[0].headers["x-freecode-conversation"]).toBe(msgCallsList[1].headers["x-freecode-conversation"]);
  });

  it("409 client_update_required：拉渠道清单更新版本后重试", async () => {
    __test__.__resetCachesForTest();
    const jwk = mkJwk();
    const payload = b64u(JSON.stringify({ refreshToken: "rt-1", dpopPrivateJwk: jwk }));
    let msg = 0;
    __test__.__setFetch(async (url, init: any) => {
      if (url.endsWith("/api/auth/oauth2/token")) return jsonRes(200, { access_token: "at-1", refresh_token: "rt-2", expires_in: 1800 });
      if (url.endsWith("/api/auth/get-session")) return jsonRes(200, {});
      if (url.endsWith("/channels/rc.json")) {
        const manifest = b64u(JSON.stringify({ version: "0.1.0-rc.9999", buildNumber: 1 }));
        return jsonRes(200, { manifest });
      }
      if (url.endsWith("/api/workspace/inference/v1/messages")) {
        msg++;
        if (msg === 1) return new Response(JSON.stringify({ code: "client_update_required" }), { status: 409, headers: { "content-type": "application/json" } });
        expect(init.headers["x-freecode-version"]).toBe("0.1.0-rc.9999");
        return sse();
      }
      throw new Error("unexpected " + url);
    });
    const inst: any = { id: "fc2", template: "freecode", apiKey: "fcv3:" + payload };
    const tpl = new FreecodeTemplate({ type: "freecode", upstream: "https://api.freecode.sh" } as any);
    const r = await tpl.chat("free", { messages: [{ role: "user", content: "hi" }], stream: true }, {}, inst);
    expect(r.status).toBe(200);
    expect(msg).toBe(2);
  });
});
