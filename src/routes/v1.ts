/**
 * 对外协议端点（网关对外那一层）。
 *
 * 从 src/server.ts 抽出来 —— server.ts 里堆着 50 多个 if (path === ...)
 * 分支，对外协议那一段单独成文件才读得动。
 *
 * 覆盖：
 *   GET  /v1/models            OpenAI 模型列表
 *   POST /v1/chat/completions  OpenAI Chat Completions（Claude Code / Codex / opencode 都走它）
 *   POST /v1/messages          Claude Messages API 原生
 *   POST /v1/responses         OpenAI Responses API 原生
 *   POST /v1/embeddings        OpenAI 兼容嵌入
 *   POST /v1/search            聚合搜索（provider 即选供应商）
 *   POST /internal/chat/completions  内部通道：测试/探活，轮询选路，不参与黏性
 *
 * 会话粘性前提：chat / messages / responses 三个端点**必须**带 `x-session-id`，
 * 缺了直接 400。不带会话的测试走 /internal/chat/completions。
 *
 * 鉴权、限流、冷却、实例选择都不在这里 —— 那是 router / gateway 的事。
 * 这里只做：协议解析 → 交给 router → 按协议回写响应。
 */

import type { Router, PickResult } from "../router.ts";
import type { ChatResult } from "../provider.ts";
import { claudeReqToChat, chatResToClaude, chatStreamToClaude } from "../protocols/claude.ts";
import { responsesReqToChat, chatResToResponses, chatStreamToResponses } from "../protocols/responses.ts";
import { SEARCH_PROVIDERS } from "../search/index.ts";
import { json } from "../http.ts";
import { readSseEventsFrom } from "../protocols/sse.ts";
import { logSystem } from "../monitor.ts";

/**
 * 上游错误响应对外回写用的头。
 *
 * Retry-After 的取值：
 *   - 上游给了 retry-after → 原样用（上游的限流/过载窗口是真实信息）
 *   - 上游没给且状态是 503/429 → 给个默认退避，引导下游别立刻重试
 *   - 其它状态（401/403/400…）→ 不给。重试也没用，给了只是让下游空转
 */
export function upstreamErrorHeaders(
  upstream: Record<string, string> | undefined,
  status: number,
): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(upstream ?? {}) };
  const given = headers["retry-after"] ?? headers["Retry-After"];
  if (given) return headers;
  if (status === 503 || status === 429) headers["Retry-After"] = "30";
  return headers;
}

/** 聚合搜索的结果形状（server.ts 里 runSearch 的返回） */
export interface SearchRunResult {
  status: number;
  error?: string;
  provider?: string;
  query?: string;
  results?: any[];
  totalResults?: number | null;
  answer?: string | null;
  via?: string;
}

export type SearchRunner = (
  providerId: string,
  query: string,
  maxResults: number,
  searchType?: string,
  extraArgs?: Record<string, unknown>,
) => Promise<SearchRunResult>;

export interface V1Deps {
  router: Router;
  runSearch: SearchRunner;
  /** config.json → sticky.requireSession。true = 无 x-session-id 直接 400 */
  requireSession: () => boolean;
}

/**
 * 会话 id：**只认 `x-session-id`**，不猜、不认别名。
 *
 * 为什么不猜：历史上用「首条 user 文本」当键，所有以同一句开头的会话撞成一个
 * pin，真实会话的黏性被冲掉（实测 126 条请求共享同一个 session）；认多个别名
 * 则不同客户端发不同头，行为不可预期。
 *
 * 两种模式，由 config.json 的 `sticky.requireSession` 决定：
 *
 *   - `true`（默认）：没有头就 400 —— 让「客户端没发头」当场暴露。
 *   - `false`：没有头也照常服务，但走**轮询选路**，既不读 pin 也不写 pin，
 *     语义与 `/internal/chat/completions` 完全一致。
 *
 * 为什么需要 `false`：pi 的上下文压缩、playground、curl 探活这类一次性请求
 * 根本不发 `x-session-id`。硬拒绝等于把这些正常功能打死（实测：pi 对老会话
 * 做压缩 → 400 missing x-session-id header）。放行它们不会污染黏性 —— 这条路
 * 根本不碰 pin。
 */
type SessionResolve =
  | { kind: "session"; id: string }
  | { kind: "none" }
  | { kind: "reject"; response: Response };

let sessionlessCount = 0;
let sessionlessReportedAt = 0;
/** 无 session 请求的报告间隔：这类请求（上下文压缩/playground/探活）是常态，
 *  不是降级信号。以前 30 秒一条 + warn 级别，在 warn 档下就是每天几千行噪音。 */
const SESSIONLESS_REPORT_MS = 5 * 60_000;
function noteSessionless(): void {
  sessionlessCount++;
  const now = Date.now();
  if (now - sessionlessReportedAt < SESSIONLESS_REPORT_MS) return;
  sessionlessReportedAt = now;
  // 计数必须清零：以前从不清零，日志写的是「30 秒内 N 次」，实际是「自启动以来 N 次」
  const n = sessionlessCount;
  sessionlessCount = 0;
  logSystem("session_missing", `无 x-session-id 的请求按轮询处理（最近 ${Math.round(SESSIONLESS_REPORT_MS / 60_000)} 分钟 ${n} 次）`, "info");
}

function resolveSession(rawHeaders: Record<string, string>, require: boolean): SessionResolve {
  const id = (rawHeaders["x-session-id"] ?? "").trim();
  if (id) return { kind: "session", id };
  if (require) {
    return {
      kind: "reject",
      response: json(400, {
        error: "missing x-session-id header",
        hint: "config.json 里 sticky.requireSession=true 时无会话请求会被拒；要放行就设 false（压缩/探活/playground），或直接走 /internal/chat/completions",
      }),
    };
  }
  noteSessionless();
  return { kind: "none" };
}

/** 有会话 → 黏性选路；无会话 → 轮询选路（不碰 pin） */
function pickFor(deps: V1Deps, model: string, session: SessionResolve): PickResult {
  return session.kind === "session" ? deps.router.pick(model, session.id) : deps.router.pickInternal(model);
}

/** 有会话传会话 id，没有传 undefined（失败时不会标记任何 pin） */
function sidOf(session: SessionResolve): string | undefined {
  return session.kind === "session" ? session.id : undefined;
}

/**
 * 选路失败 → 响应。**两种失败要分开报**：
 *   - `unknown_model`       → 404（客户端写错了模型名）
 *   - `no_healthy_instance` → 503（模型存在，但该模型的实例全在冷却或被隔离）
 *
 * 以前两者都报 404「unknown model」，把「实例全挂了」伪装成「模型不存在」，
 * 排查时完全看不出真相。
 */
function pickFailure(r: { reason: string }, model: unknown): Response {
  if (r.reason === "unknown_model") {
    return json(404, { error: { message: `unknown model: ${model}`, type: "invalid_request_error" } });
  }
  return json(503, {
    error: {
      message: `no healthy instance for model ${model}: all instances are cooling down or banned`,
      type: "service_unavailable",
    },
  });
}

/**
 * 读上游错误响应体。
 *
 * 读失败时以前是静默吞掉、直接回一句 `upstream ${status}` —— 于是
 * 「上游没给错误体」和「错误体读不出来」在下游眼里长得一模一样，排查时
 * 完全无从下手。现在读失败要记 warn，并把这件事写进回给下游的文本里。
 */
async function readUpstreamBody(result: ChatResult): Promise<string> {
  if (!result.body) return "";
  try {
    return await new Response(result.body).text();
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 160);
    logSystem("upstream_body_read_failed", `status=${result.status} ${msg}`, "warn");
    return `[myrelay] 上游 ${result.status} 的错误响应体读取失败：${msg}`;
  }
}

/** ChatResult → Response：成功透流，失败透错误体（不吞上游错误） */
async function toChatResponse(result: ChatResult): Promise<Response> {
  if (result.status === 200 && result.body) {
    const headers: Record<string, string> = { ...(result.headers ?? {}) };
    if (!headers["content-type"]) headers["content-type"] = "text/event-stream";
    headers["cache-control"] = "no-cache";
    return new Response(result.body, { status: 200, headers });
  }
  const text = await readUpstreamBody(result);
  const outStatus = result.status;
  const headers = upstreamErrorHeaders(result.headers, outStatus);
  return new Response(text || JSON.stringify({ error: `upstream ${result.status}` }), {
    status: outStatus, headers,
  });
}

/**
 * 处理 /v1/* 对外端点。
 * 返回 null = 这个 path 不是 /v1 端点，交给上层继续匹配。
 */
export async function handleV1(req: Request, path: string, deps: V1Deps): Promise<Response | null> {
  if (req.method === "GET" && path.startsWith("/v1/models")) {
    return json(200, { object: "list", data: deps.router.modelList() });
  }

  /* ── 内部通道：测试/探活用，不参与黏性 ── */
  if (
    req.method === "POST" &&
    (path === "/internal/chat/completions" || path === "/internal/v1/chat/completions")
  ) {
    let body: Record<string, any>;
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return json(400, { error: "invalid json" });
    }
    const rawHeaders: Record<string, string> = {};
    req.headers.forEach((v, k) => { rawHeaders[k] = v; });

    // 轮询选路：不读 pin、不写 pin。session 传 undefined → 失败时不会标记任何会话的 pin。
    const picked = deps.router.pickInternal(String(body.model ?? ""));
    if (!picked.ok) return pickFailure(picked, body.model);

    const result = await deps.router.chat(picked.resolved, body, rawHeaders, undefined, { path });
    return toChatResponse(result);
  }

  if (req.method === "POST" && (path === "/v1/chat/completions" || path === "/chat/completions")) {
    let body: Record<string, any>;
    try {
      body = (await req.json()) as Record<string, any>;
    } catch {
      return json(400, { error: "invalid json" });
    }

    // 小写键的原始 header：客户端自带的 session id 要靠它识别
    const rawHeaders: Record<string, string> = {};
    req.headers.forEach((v, k) => { rawHeaders[k] = v; });

    // 会话 id 必须由客户端提供。没有就 400 —— 不猜、不兜底。
    // 猜出来的会话会让所有无头请求挤进同一个 pin，把真实会话的黏性冲掉。
    const session = resolveSession(rawHeaders, deps.requireSession());
    if (session.kind === "reject") return session.response;

    const picked = pickFor(deps, String(body.model ?? ""), session);
    if (!picked.ok) return pickFailure(picked, body.model);

    const result = await deps.router.chat(picked.resolved, body, rawHeaders, sidOf(session), { path });
    return toChatResponse(result);
  }

  /* ── /v1/messages：Claude Messages API 对外 ── */
  if (req.method === "POST" && (path === "/v1/messages" || path === "/messages")) {
    let body: Record<string, any>;
    try { body = (await req.json()) as Record<string, any>; } catch { return json(400, { error: "invalid json" }); }

    const rawHeaders: Record<string, string> = {};
    req.headers.forEach((v, k) => { rawHeaders[k] = v; });
    const session = resolveSession(rawHeaders, deps.requireSession());
    if (session.kind === "reject") return claudeError(400, "missing x-session-id header");

    const chat = claudeReqToChat(body);
    const wantStream = body.stream === true;
    const picked = pickFor(deps, String(chat.model ?? ""), session);
    if (!picked.ok) {
      return picked.reason === "unknown_model"
        ? claudeError(404, `unknown model: ${chat.model}`)
        : claudeError(503, `no healthy instance for model ${chat.model}: all instances are cooling down or banned`);
    }

    const result = await deps.router.chat(picked.resolved, chat, rawHeaders, sidOf(session), { path });

    if (result.status !== 200 || !result.body) {
      const text = await readUpstreamBody(result);
      return claudeError(result.status, text || `upstream ${result.status}`);
    }

    // 上游一律流式；客户端要非流式就聚合
    if (!wantStream) {
      let aggregated: any;
      try {
        aggregated = await aggregateSSE(result.body);
      } catch (e) {
        return claudeError(502, String((e as Error)?.message ?? e).slice(0, 240));
      }
      return json(200, chatResToClaude(aggregated, String(chat.model)));
    }
    return new Response(chatStreamToClaude(result.body, String(chat.model)), {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
    });
  }

  /* ── /v1/responses：OpenAI Responses API 对外 ── */
  if (req.method === "POST" && (path === "/v1/responses" || path === "/responses")) {
    let body: Record<string, any>;
    try { body = (await req.json()) as Record<string, any>; } catch { return json(400, { error: "invalid json" }); }

    const rawHeaders: Record<string, string> = {};
    req.headers.forEach((v, k) => { rawHeaders[k] = v; });
    const session = resolveSession(rawHeaders, deps.requireSession());
    if (session.kind === "reject") return session.response;

    const chat = responsesReqToChat(body);
    const wantStream = body.stream === true;
    const picked = pickFor(deps, String(chat.model ?? ""), session);
    if (!picked.ok) return pickFailure(picked, chat.model);

    const result = await deps.router.chat(picked.resolved, chat, rawHeaders, sidOf(session), { path });

    if (result.status !== 200 || !result.body) {
      const text = await readUpstreamBody(result);
      const outStatus = result.status;
      const headers = upstreamErrorHeaders(result.headers, outStatus);
      return new Response(text || JSON.stringify({ error: { message: `upstream ${result.status}` } }), {
        status: outStatus, headers,
      });
    }

    if (!wantStream) {
      let aggregated: any;
      try {
        aggregated = await aggregateSSE(result.body);
      } catch (e) {
        return new Response(JSON.stringify({ error: { message: String((e as Error)?.message ?? e).slice(0, 240), type: "server_error" } }), {
          status: 502, headers: { "content-type": "application/json" },
        });
      }
      return json(200, chatResToResponses(aggregated, String(chat.model)));
    }
    return new Response(chatStreamToResponses(result.body, String(chat.model)), {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
    });
  }

  /* ── /v1/embeddings：OpenAI 兼容嵌入 ── */
  if (req.method === "POST" && (path === "/v1/embeddings" || path === "/embeddings")) {
    let body: Record<string, any>;
    try { body = (await req.json()) as Record<string, any>; } catch { return json(400, { error: "invalid json" }); }
    // 嵌入没有「会话」概念：不参与黏性，轮询选路（否则所有嵌入请求共用一个 pin）
    const picked = deps.router.pickInternal(String(body.model ?? ""));
    if (!picked.ok) return pickFailure(picked, body.model);
    const result = await deps.router.embed(picked.resolved, body, undefined, { path });
    if (result.status === 200 && result.body) {
      const headers: Record<string, string> = { ...(result.headers ?? {}) };
      if (!headers["content-type"]) headers["content-type"] = "application/json";
      return new Response(result.body, { status: 200, headers });
    }
    const text = await readUpstreamBody(result);
    const outStatus = result.status;
    const headers = upstreamErrorHeaders(result.headers, outStatus);
    return new Response(text || JSON.stringify({ error: `upstream ${result.status}` }), {
      status: outStatus, headers,
    });
  }

  /* ── /v1/search：聚合搜索端口（provider 即选供应商，实例多出时加权+故障转移） ── */
  if (req.method === "POST" && (path === "/v1/search" || path === "/search")) {
    let body: Record<string, any>;
    try { body = (await req.json()) as Record<string, any>; } catch { return json(400, { error: "invalid json" }); }
    const providerId = String(body.provider ?? body.model ?? "").trim();
    const query = String(body.query ?? "").trim();
    if (!providerId) return json(400, { error: `missing provider（供应商 id：${Object.keys(SEARCH_PROVIDERS).join(" / ")}）` });
    if (!query) return json(400, { error: "missing query" });
    const maxResults = Math.max(1, Math.min(10, Number(body.max_results ?? 5) || 5));
    const r = await deps.runSearch(providerId, query, maxResults, body.search_type ? String(body.search_type) : undefined);
    if (r.status !== 200) return json(r.status, { error: r.error });
    return json(200, { provider: r.provider, query, results: r.results, totalResults: r.totalResults, answer: r.answer ?? null, via: r.via });
  }


  return null;
}

function claudeError(status: number, message: string): Response {
  const type = status === 404 ? "not_found_error" : status === 401 ? "authentication_error" : "api_error";
  return new Response(JSON.stringify({ type: "error", error: { type, message } }), {
status, headers: { "content-type": "application/json" },
  });
}

/** 把 OpenAI SSE 流聚合成一个非流式 chat 响应对象 */
async function aggregateSSE(stream: ReadableStream<Uint8Array>): Promise<any> {
  const dec = new TextDecoder();
  const reader = stream.getReader();

  // 先读第一块判断：上游可能直接回非流式 JSON（当内部请求 stream:false 时）
  const firstChunk = await reader.read();
  const firstText = firstChunk.done ? "" : dec.decode(firstChunk.value, { stream: true });
  const trimmed = firstText.trimStart();
  if (trimmed && !trimmed.startsWith("data:") && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
    // 非流式 JSON：把剩余读完直接解析
    let all = firstText;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      all += dec.decode(value, { stream: true });
    }
    try { reader.releaseLock(); } catch { /* 流已结束，释放锁失败无所谓 */ }
    try {
      return JSON.parse(all);
    } catch (e) {
      // 上游说这是 JSON（以 { / [ 开头）却解析不了 —— 必须炸出来。
      // 以前这里 return { choices: [] }，把「上游吐了坏数据」伪装成「模型没说话」。
      const msg = String((e as Error)?.message ?? e).slice(0, 160);
      logSystem("upstream_json_parse_failed", `bytes=${all.length} ${msg}`, "warn");
      throw new Error(`上游非流式响应不是合法 JSON（${all.length} 字节）：${msg}`);
    }
  }

  let content = "";
  let finish: string | null = null;
  const toolCalls: any[] = [];
  let usage: any = null;
  let id = `chatcmpl-${Date.now().toString(36)}`;
  let model = "";

  // 首块（firstText）已在上面读过：先把它里的事件解析掉，
  // 后续块交给公共解析器接着读。
  await readSseEventsFrom(reader, firstText, (ev: any) => {
    if (ev.id) id = ev.id;
    if (ev.model) model = ev.model;
    if (ev.usage) usage = ev.usage;
    const ch = ev.choices?.[0];
    if (!ch) return;
    if (ch.delta?.content) content += ch.delta.content;
    for (const tc of ch.delta?.tool_calls ?? []) {
      const idx = tc.index ?? 0;
      if (!toolCalls[idx]) toolCalls[idx] = { id: tc.id, type: "function", function: { name: tc.function?.name ?? "", arguments: "" } };
      if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
    }
    if (ch.finish_reason) finish = ch.finish_reason;
  });

  const message: any = { role: "assistant", content: content || null };
  const calls = toolCalls.filter(Boolean);
  if (calls.length) message.tool_calls = calls;
  return {
id, object: "chat.completion", model, created: Math.floor(Date.now() / 1000),
choices: [{ index: 0, message, finish_reason: finish ?? "stop" }],
usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}
