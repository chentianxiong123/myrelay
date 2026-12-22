import { describe, expect, it } from "bun:test";
import { handleV1 } from "../src/routes/v1.ts";
import { Gateway } from "../src/gateway.ts";
import { Router } from "../src/router.ts";
import type { InstanceConfig } from "../src/config.ts";

/**
 * 会话粘性的严格性：
 *   - chat / messages / responses 缺 `x-session-id` → 400，不猜、不兜底
 *   - /internal/chat/completions 走轮询，不读也不写 sticky
 *   - embeddings 无会话概念 → 也走轮询
 *
 * 用一个假 Router 记录被调用时收到的 session，验证「传下去的到底是什么」。
 */

const insts: InstanceConfig[] = [
  { id: "a", template: "t", name: "a", enabled: true, proxy: "" },
  { id: "b", template: "t", name: "b", enabled: true, proxy: "" },
];

/** 假 router：只记录 pick / pickInternal / chat 的入参，chat 一律返回 200 空流 */
function fakeRouter(fail?: "unknown_model" | "no_healthy_instance") {
  const calls: { kind: "pick" | "pickInternal"; session?: string; model: string }[] = [];
  const chatSessions: (string | undefined)[] = [];
  const resolved = {
    template: { chat: async () => ({ status: 200, body: null }) },
    instance: insts[0],
    model: "m",
    publicId: "t/m",
  } as any;
  const ok = () => (fail ? ({ ok: false, reason: fail } as const) : ({ ok: true, resolved } as const));
  const router = {
    pick(model: string, session: string) {
      calls.push({ kind: "pick", session, model });
      return ok();
    },
    pickInternal(model: string) {
      calls.push({ kind: "pickInternal", model });
      return ok();
    },
    async chat(_r: any, _b: any, _h: any, session?: string) {
      chatSessions.push(session);
      return {
        status: 200,
        body: new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
            c.close();
          },
        }),
        headers: {},
      } as any;
    },
    async embed(_r: any, _b: any, session?: string) {
      chatSessions.push(session);
      return { status: 200, body: null } as any;
    },
    modelList() {
      return [];
    },
  } as any;
  return { router, calls, chatSessions };
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://x${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const deps = (router: any) => ({
  router,
  runSearch: (async () => ({ status: 404 })) as any,
  requireSession: () => true,
});
/** sticky.requireSession=false：无会话请求放行 */
const depsLoose = (router: any) => ({
  router,
  runSearch: (async () => ({ status: 404 })) as any,
  requireSession: () => false,
});

describe("会话粘性：x-session-id 是硬要求", () => {
  it("chat/completions 缺 x-session-id → 400，且不进入路由", async () => {
    const { router, calls } = fakeRouter();
    const res = await handleV1(
      post("/v1/chat/completions", { model: "t/m", messages: [] }),
      "/v1/chat/completions",
      deps(router),
    );
    expect(res!.status).toBe(400);
    expect(calls.length).toBe(0); // 根本没选实例
    const body = (await res!.json()) as any;
    expect(body.error).toContain("x-session-id");
    expect(body.hint).toContain("/internal/");
  });

  it("chat/completions 带了 → 用这个 id 选实例并透传下去", async () => {
    const { router, calls, chatSessions } = fakeRouter();
    const res = await handleV1(
      post("/v1/chat/completions", { model: "t/m", messages: [] }, { "x-session-id": "sid-1" }),
      "/v1/chat/completions",
      deps(router),
    );
    expect(res!.status).toBe(200);
    expect(calls[0]).toEqual({ kind: "pick", session: "sid-1", model: "t/m" });
    expect(chatSessions[0]).toBe("sid-1");
  });

  it("只认 x-session-id：别名头不再生效", async () => {
    const { router } = fakeRouter();
    for (const alias of ["x-opencode-session", "x-opencode-session-id", "x-session-affinity", "session_id"]) {
      const res = await handleV1(
        post("/v1/chat/completions", { model: "t/m", messages: [] }, { [alias]: "aliased" }),
        "/v1/chat/completions",
        deps(router),
      );
      expect(res!.status).toBe(400);
    }
  });

  it("messages 缺 x-session-id → 400", async () => {
    const { router, calls } = fakeRouter();
    const res = await handleV1(
      post("/v1/messages", { model: "t/m", messages: [] }),
      "/v1/messages",
      deps(router),
    );
    expect(res!.status).toBe(400);
    expect(calls.length).toBe(0);
  });

  it("responses 缺 x-session-id → 400", async () => {
    const { router, calls } = fakeRouter();
    const res = await handleV1(
      post("/v1/responses", { model: "t/m", input: [] }),
      "/v1/responses",
      deps(router),
    );
    expect(res!.status).toBe(400);
    expect(calls.length).toBe(0);
  });
});

describe("内部通道：不参与黏性", () => {
  it("/internal/chat/completions 不需要 session，走 pickInternal", async () => {
    const { router, calls, chatSessions } = fakeRouter();
    const res = await handleV1(
      post("/internal/chat/completions", { model: "t/m", messages: [] }),
      "/internal/chat/completions",
      deps(router),
    );
    expect(res!.status).toBe(200);
    expect(calls[0]).toEqual({ kind: "pickInternal", model: "t/m" });
    // session 传 undefined → router.chat 失败时不会标记任何会话的 pin
    expect(chatSessions[0]).toBeUndefined();
  });

  it("即使带了 x-session-id，内部通道也不拿它选实例", async () => {
    const { router, calls } = fakeRouter();
    await handleV1(
      post("/internal/chat/completions", { model: "t/m", messages: [] }, { "x-session-id": "should-ignore" }),
      "/internal/chat/completions",
      deps(router),
    );
    expect(calls[0].kind).toBe("pickInternal");
    expect(calls[0].session).toBeUndefined();
  });

  it("embeddings 无会话概念 → 也走 pickInternal", async () => {
    const { router, calls, chatSessions } = fakeRouter();
    await handleV1(post("/v1/embeddings", { model: "t/m", input: "x" }), "/v1/embeddings", deps(router));
    expect(calls[0].kind).toBe("pickInternal");
    expect(chatSessions[0]).toBeUndefined();
  });
});

describe("选路失败：404 与 503 必须分开", () => {
  it("模型不存在 → 404 unknown model", async () => {
    const { router } = fakeRouter("unknown_model");
    const res = await handleV1(
      post("/v1/chat/completions", { model: "nope/x", messages: [] }, { "x-session-id": "s" }),
      "/v1/chat/completions",
      deps(router),
    );
    expect(res!.status).toBe(404);
    const body = (await res!.json()) as any;
    expect(body.error.type).toBe("invalid_request_error");
    expect(body.error.message).toContain("unknown model");
  });

  it("实例全在冷却 → 503，不是 404（不把「实例全挂了」伪装成「模型不存在」）", async () => {
    const { router, chatSessions } = fakeRouter("no_healthy_instance");
    const res = await handleV1(
      post("/v1/chat/completions", { model: "t/m", messages: [] }, { "x-session-id": "s" }),
      "/v1/chat/completions",
      deps(router),
    );
    expect(res!.status).toBe(503);
    const body = (await res!.json()) as any;
    expect(body.error.type).toBe("service_unavailable");
    expect(body.error.message).toContain("no healthy instance");
    expect(chatSessions.length).toBe(0); // 没进入转发
  });

  it("内部通道同样区分：实例全冷却 → 503", async () => {
    const { router } = fakeRouter("no_healthy_instance");
    const res = await handleV1(
      post("/internal/chat/completions", { model: "t/m", messages: [] }),
      "/internal/chat/completions",
      deps(router),
    );
    expect(res!.status).toBe(503);
  });

  it("messages 端点：实例全冷却 → 503（Claude 错误体）", async () => {
    const { router } = fakeRouter("no_healthy_instance");
    const res = await handleV1(
      post("/v1/messages", { model: "t/m", messages: [] }, { "x-session-id": "s" }),
      "/v1/messages",
      deps(router),
    );
    expect(res!.status).toBe(503);
  });
});

describe("Gateway.selectRoundRobin：不碰 sticky", () => {
  it("多次轮询不产生任何 pin", () => {
    const g = new Gateway("sticky", 100);
    for (let i = 0; i < 5; i++) g.selectRoundRobin(insts);
    expect(g.stickyMap.size).toBe(0);
  });

  it("不影响已有 pin，也不被已有 pin 影响", () => {
    const g = new Gateway("sticky", 100, { ttlSeconds: 86400, maxEntries: 100 });
    // 先给 s1 打一个真实 pin
    const pinned = g.select("s1", insts)!.id;
    expect(g.stickyMap.size).toBe(1);
    // 内部轮询多次：pin 不变、数量不增
    for (let i = 0; i < 5; i++) g.selectRoundRobin(insts);
    expect(g.stickyMap.size).toBe(1);
    expect(g.stickyMap.get("s1")!.instanceId).toBe(pinned);
  });
});

describe("Router.templateFor：未知模型不兜底默认模板", () => {
  function makeRouter() {
    const cfg = {
      strategy: "sticky",
      cooldownMs: 60_000,
      quotaCooldownMs: 60_000,
      templates: {
        alpha: { type: "openai", upstream: "http://127.0.0.1:1", models: ["m1"] },
      },
      instances: [{ id: "a1", template: "alpha", name: "a1", enabled: true }],
      default: "alpha",
    } as any;
    return new Router(cfg);
  }

  it("已声明模型（带前缀）能选到实例", () => {
    const r = makeRouter();
    const p = r.pick("alpha/m1", "s");
    expect(p.ok).toBe(true);
  });

  it("裸名按声明匹配", () => {
    const r = makeRouter();
    expect(r.pick("m1", "s").ok).toBe(true);
  });

  it("未声明的模型 → unknown_model（以前会兜底丢给默认模板的实例）", () => {
    const r = makeRouter();
    const p = r.pick("nope/nope", "s");
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reason).toBe("unknown_model");
  });

  it("模型存在但实例全冷却 → no_healthy_instance（不是 unknown_model）", () => {
    const r = makeRouter();
    r.gateway.fail(undefined, "a1");
    const p = r.pick("alpha/m1", "s");
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reason).toBe("no_healthy_instance");
  });
});

describe("黏性 pin 键 = 会话 + 模型", () => {
  function makeRouter() {
    const cfg = {
      strategy: "sticky",
      cooldownMs: 60_000,
      quotaCooldownMs: 60_000,
      templates: {
        alpha: { type: "openai", upstream: "http://127.0.0.1:1", models: ["m1", "m2"] },
      },
      instances: [
        { id: "a1", template: "alpha", name: "a1", enabled: true },
        { id: "a2", template: "alpha", name: "a2", enabled: true },
      ],
      default: "alpha",
    } as any;
    return new Router(cfg);
  }

  it("同一会话用两个模型 → 两条独立 pin，切模型不再互相覆盖", () => {
    const r = makeRouter();
    const p1 = r.pick("alpha/m1", "s");
    const p2 = r.pick("alpha/m2", "s");
    expect(p1.ok && p2.ok).toBe(true);
    expect(r.gateway.stickyMap.size).toBe(2); // 一个会话两条 pin
    // 切回 m1：应回到第一次的实例，而不是被 m2 的 pin 带走
    const p3 = r.pick("alpha/m1", "s");
    expect(p3.ok).toBe(true);
    if (p1.ok && p3.ok) expect(p3.resolved.instance.id).toBe(p1.resolved.instance.id);
  });

  it("裸名与带前缀名指向同一个 pin（写法不同不分裂会话）", () => {
    const r = makeRouter();
    const p1 = r.pick("alpha/m1", "s");
    const p2 = r.pick("m1", "s");
    expect(p1.ok && p2.ok).toBe(true);
    expect(r.gateway.stickyMap.size).toBe(1);
    if (p1.ok && p2.ok) expect(p2.resolved.instance.id).toBe(p1.resolved.instance.id);
  });

  it("不同会话用同一模型 → 两条独立 pin", () => {
    const r = makeRouter();
    r.pick("alpha/m1", "s1");
    r.pick("alpha/m1", "s2");
    expect(r.gateway.stickyMap.size).toBe(2);
  });

  it("pinKey 带上模板/模型，chat 失败时用它标记（不会错标到别的模型）", () => {
    const r = makeRouter();
    const p = r.pick("alpha/m1", "s");
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.resolved.pinKey).toContain("alpha/m1");
  });
});

/**
 * `sticky.requireSession = false`：没有 x-session-id 也照常服务，但走轮询。
 *
 * 为什么需要这个模式：pi 的上下文压缩、playground、curl 探活根本不发这个头，
 * 硬 400 会把正常功能打死（实测：pi 压缩 → 400 missing x-session-id header）。
 * 放行不会污染黏性 —— 这条路既不读 pin 也不写 pin。
 */
describe("sticky.requireSession=false：无会话请求放行，但走轮询", () => {
  it("chat/completions 缺头 → 200，走 pickInternal，chat 收到 undefined", async () => {
    const { router, calls, chatSessions } = fakeRouter();
    const res = await handleV1(
      post("/v1/chat/completions", { model: "t/m", messages: [] }),
      "/v1/chat/completions",
      depsLoose(router),
    );
    expect(res!.status).toBe(200);
    expect(calls[0]).toEqual({ kind: "pickInternal", model: "t/m" });
    // 传 undefined → 失败时不会标记任何会话的 pin
    expect(chatSessions[0]).toBeUndefined();
  });

  it("带了头 → 仍然走黏性 pick（放行 ≠ 放弃黏性）", async () => {
    const { router, calls, chatSessions } = fakeRouter();
    const res = await handleV1(
      post("/v1/chat/completions", { model: "t/m", messages: [] }, { "x-session-id": "sid-1" }),
      "/v1/chat/completions",
      depsLoose(router),
    );
    expect(res!.status).toBe(200);
    expect(calls[0]).toEqual({ kind: "pick", session: "sid-1", model: "t/m" });
    expect(chatSessions[0]).toBe("sid-1");
  });

  it("messages 缺头 → 也放行，且走 pickInternal", async () => {
    const { router, calls } = fakeRouter();
    const res = await handleV1(
      post("/v1/messages", { model: "t/m", messages: [] }),
      "/v1/messages",
      depsLoose(router),
    );
    expect(res!.status).not.toBe(400);
    expect(calls[0]).toEqual({ kind: "pickInternal", model: "t/m" });
  });

  it("responses 缺头 → 也放行，且走 pickInternal", async () => {
    const { router, calls } = fakeRouter();
    const res = await handleV1(
      post("/v1/responses", { model: "t/m", input: [] }),
      "/v1/responses",
      depsLoose(router),
    );
    expect(res!.status).not.toBe(400);
    expect(calls[0]).toEqual({ kind: "pickInternal", model: "t/m" });
  });
});
