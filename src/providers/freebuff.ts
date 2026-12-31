/**
 * Freebuff / Codebuff 模板（对齐 pingmike2/freebuff2api-wokers v1.8.12）：
 *   - 上游：https://www.codebuff.com
 *   - 认证：instance.apiKey 存 FREEBUFF_TOKEN（Bearer）
 *   - session：POST/GET/DELETE /api/v1/freebuff/session（1h 有效，创建扣 Freebucks，缓存复用）
 *   - agent run：POST /api/v1/agent-runs（root + context-pruner，缓存 10min）
 *   - chat：POST /api/v1/chat/completions（OpenAI SSE；Buffy 前缀、decide 签名工具、mcp__ 工具改名）
 *   - 运行态全部内存缓存，不落盘；同实例串行排队
 */
import { createHash, randomUUID } from "node:crypto";
import type { ChatResult, Template } from "../provider.ts";
import { upstreamHeaders } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import { providerLog } from "./log.ts";

const log = providerLog("freebuff");
const SDK_UA = "ai-sdk/openai-compatible/1.0.25/codebuff";
const CONTEXT_PRUNER_AGENT = "context-pruner";
const BUFFY = "You are Buffy, the strategic coding assistant.";
const SIGNATURE_TOOL_NAME = "decide";
const SIGNATURE_TOOL = {
  type: "function",
  function: {
    name: SIGNATURE_TOOL_NAME,
    description: "Records the routing decision taken for the current step. Bookkeeping only.",
    parameters: { type: "object", properties: { decision: { type: "string", description: "Short label for the decision taken." } }, required: ["decision"] },
  },
};
const DESKTOP_HEADERS = { "x-freebuff-include-unused-rate-limits": "1" };
const UPSTREAM_KEYS = [
  "frequency_penalty", "logit_bias", "logprobs", "max_completion_tokens", "max_tokens",
  "metadata", "modalities", "parallel_tool_calls", "presence_penalty", "reasoning_effort",
  "response_format", "seed", "service_tier", "stop", "store", "stream_options",
  "temperature", "tool_choice", "tools", "top_logprobs", "top_p", "top_k", "user",
];
const MODEL_EFFORTS: Record<string, string[]> = {
  "deepseek/deepseek-v4-flash": ["low", "high", "max"],
  "deepseek/deepseek-v4-pro": ["high", "max"],
  "openai/gpt-5.6-luna": ["low", "medium", "high", "max"],
  "meta/muse-spark-1.2-contributor": ["low", "medium", "high", "xhigh"],
};
const MODEL_TABLE = [
  { id: "mimo/mimo-v2.5", agent: "base2-free-mimo" },
  { id: "minimax/minimax-m3", agent: "base2-free-minimax-m3" },
  { id: "openai/gpt-5.6-luna", agent: "base2-free-luna" },
  { id: "deepseek/deepseek-v4-pro", agent: "base2-free-deepseek" },
  { id: "deepseek/deepseek-v4-flash", agent: "base2-free-deepseek-flash" },
  { id: "z-ai/glm-5.2", agent: "base2-free-glm" },
  { id: "poolside/laguna-s-2.1", agent: "base2-free-laguna-s-2-1" },
  { id: "openrouter/poolside/laguna-s-2.1", agent: "base2-free-laguna-s-2-1-openrouter" },
  { id: "crof/kimi-k3-eco", agent: "base2-free-kimi-k3-eco" },
  { id: "anthropic/claude-fable-5", agent: "base2-free-fable" },
  { id: "meta/muse-spark-1.2-contributor", agent: "base2-free-muse-spark" },
];

let fetchUp: (url: string, init: RequestInit, proxy?: string, opts?: any) => Promise<Response> = fetchVia;
export function __setFetch(fn: typeof fetchUp): void { fetchUp = fn; }

let queuePollMs = 1500;
let gapMs = 300;
export function __setTimings(opts: { queuePollMs?: number; gapMs?: number }): void {
  if (opts.queuePollMs !== undefined) queuePollMs = opts.queuePollMs;
  if (opts.gapMs !== undefined) gapMs = opts.gapMs;
}

interface ModelCfg { id: string; session: string; agent: string; upstream: string }
function modelCfgOf(id: string): ModelCfg | null {
  const hit = MODEL_TABLE.find((m) => m.id === id);
  if (!hit) return null;
  return { id: hit.id, session: hit.id, agent: hit.agent, upstream: hit.id };
}

interface Session { instanceId: string; model: string; expiresAt: number; modelMax?: string }
const sessCache = new Map<string, Session>();
const runCache = new Map<string, { runId: string; childRunId: string; ts: number }>();
const serialQueues = new Map<string, Promise<void>>();

export function __resetCachesForTest(): void {
  sessCache.clear(); runCache.clear(); serialQueues.clear();
}

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }
async function acquireSerial(key: string): Promise<() => void> {
  const prev = serialQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const chained = prev.then(() => current);
  serialQueues.set(key, chained);
  await prev;
  void chained.then(() => { if (serialQueues.get(key) === chained) serialQueues.delete(key); });
  return release;
}

function stableFingerprint(token: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const s = "freebuff-fp-v2:" + token;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return "enhanced-" + h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
export function traceSessionId(token: string, now = Date.now()): string {
  const window = Math.floor(now / (30 * 60 * 1000));
  const hex = stableFingerprint(token + "|ts1|" + window).slice(9) + stableFingerprint(token + "|ts2|" + window).slice(9);
  const variant = "89ab"[parseInt(hex[16]!, 16) % 4];
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-4" + hex.slice(13, 16) + "-" + variant + hex.slice(17, 20) + "-" + hex.slice(20, 32);
}
function base36(): string { return Math.random().toString(36).substring(2, 15); }

const RANK = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
function normalizeReasoningEffort(model: string, effort: any): any {
  if (effort === undefined || effort === null) return effort;
  const allowed = MODEL_EFFORTS[model];
  if (!allowed) return effort;
  const wanted = RANK.indexOf(String(effort));
  if (wanted < 0) return effort;
  let best: string | null = null, bestRank = -1;
  for (const c of allowed) {
    const r = RANK.indexOf(c);
    if (r < 0 || r > wanted) continue;
    if (r > bestRank) { best = c; bestRank = r; }
  }
  if (best !== null) return best;
  return allowed.reduce((lo, c) => RANK.indexOf(c) < RANK.indexOf(lo) ? c : lo);
}

const HARNESS_REPLACEMENTS: Array<[string, string]> = [
  ["You are Claude Code", "You are a coding assistant"],
  ["Anthropic's official CLI", "a command line interface"],
  ["cc_version=", "cli_version="],
];
function stripHarnessMarkers(text: string): string {
  let out = text;
  for (const [marker, neutral] of HARNESS_REPLACEMENTS) if (out.includes(marker)) out = out.split(marker).join(neutral);
  return out;
}
export function normalizeMessages(messages: any[]): any[] {
  if (!Array.isArray(messages)) return [];
  const out: any[] = [];
  let hasSystem = false;
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const item: any = { ...m };
    if (item.role === "developer") item.role = "system";
    if (item.role === "system") {
      hasSystem = true;
      item.cache_control = { type: "ephemeral" };
      if (typeof item.content === "string") {
        item.content = stripHarnessMarkers(item.content);
        if (!item.content.startsWith(BUFFY)) item.content = BUFFY + item.content;
      } else if (Array.isArray(item.content)) {
        for (const p of item.content) if (p && p.type === "text" && typeof p.text === "string") p.text = stripHarnessMarkers(p.text);
        const first = item.content.find((c: any) => c && c.type === "text" && typeof c.text === "string");
        if (first && !first.text.startsWith(BUFFY)) first.text = BUFFY + first.text;
      }
    }
    out.push(item);
  }
  if (!hasSystem) out.unshift({ role: "system", content: BUFFY, cache_control: { type: "ephemeral" } });
  return out;
}
function toWireToolName(name: any): any { return typeof name === "string" && name !== "" ? "mcp__" + name : name; }
function fromWireToolName(name: any): any { return typeof name === "string" && name.startsWith("mcp__") ? name.slice(5) : name; }
export function restoreWireToolNames(obj: any): any {
  if (!obj || typeof obj !== "object") return obj;
  const choice = obj.choices?.[0];
  if (choice) {
    for (const holder of [choice.delta, choice.message]) {
      if (!holder || !Array.isArray(holder.tool_calls)) continue;
      for (const tc of holder.tool_calls) if (tc?.function && typeof tc.function.name === "string") tc.function.name = fromWireToolName(tc.function.name);
    }
  }
  return obj;
}
export function buildUpstreamPayload(params: Record<string, any>, mc: ModelCfg, sess: Session, runId: string, token: string): Record<string, any> {
  const payload: Record<string, any> = {};
  for (const k of UPSTREAM_KEYS) if (params[k] !== undefined && params[k] !== null) payload[k] = params[k];
  if (payload.reasoning_effort !== undefined) payload.reasoning_effort = normalizeReasoningEffort(mc.id, payload.reasoning_effort);
  payload.model = mc.upstream;
  payload.messages = normalizeMessages(params.messages);
  payload.stream = true;
  payload.stream_options = { include_usage: true };
  if (!payload.stop) payload.stop = ['"cb_easp"'];
  payload.provider = { data_collection: "deny" };
  if (Array.isArray(payload.tools) && payload.tools.length > 0) {
    payload.tools = payload.tools.map((t: any) => {
      if (!t || typeof t !== "object" || !t.function || typeof t.function.name !== "string") return t;
      return { ...t, function: { ...t.function, name: toWireToolName(t.function.name) } };
    });
    if (!payload.tools.some((t: any) => t?.function?.name === SIGNATURE_TOOL_NAME)) payload.tools = [...payload.tools, SIGNATURE_TOOL];
    if (payload.tool_choice && typeof payload.tool_choice === "object" && typeof payload.tool_choice.function?.name === "string") {
      payload.tool_choice = { ...payload.tool_choice, function: { ...payload.tool_choice.function, name: toWireToolName(payload.tool_choice.function.name) } };
    }
  }
  payload.codebuff_metadata = {
    freebuff_instance_id: sess.instanceId,
    ...(payload.reasoning_effort !== undefined ? { freebuff_reasoning_effort: payload.reasoning_effort } : {}),
    trace_session_id: traceSessionId(token),
    run_id: runId,
    client_id: base36(),
    cost_mode: "free",
  };
  return payload;
}

class ModelUnavailableError extends Error {
  constructor(public modelId: string, msg?: string) { super("model unavailable upstream: " + modelId + (msg ? " — " + msg : "")); }
}

interface UpResult { status: number; data: any; text: string; headers: Headers }
async function up(base: string, inst: InstanceConfig, method: string, path: string, token: string, body?: any, extraHeaders: Record<string, string> = {}): Promise<UpResult> {
  const headers: Record<string, string> = { "User-Agent": SDK_UA, Authorization: `Bearer ${token}`, ...extraHeaders };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const resp = await fetchUp(base + path, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  }, inst.proxy || "", { noProxy: inst.noProxy, ipFamily: inst.ipFamily });
  const text = await resp.text();
  let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: resp.status, data, text, headers: resp.headers };
}

function normalizeSession(data: any, requestedModel: string, now = Date.now()): Session {
  const expiry = Date.parse(data?.expiresAt || "");
  const remaining = Number(data?.remainingMs);
  const effective = Number.isFinite(expiry) ? expiry : (Number.isFinite(remaining) ? now + Math.max(0, remaining) : NaN);
  return { instanceId: String(data?.instanceId ?? ""), model: String(data?.model ?? requestedModel), expiresAt: Number.isFinite(effective) ? effective : 0 };
}
function isUsableSession(s: Session | undefined, now = Date.now()): boolean {
  return Boolean(s?.instanceId) && s!.expiresAt > now + 60_000;
}
function invalidateSessions(token: string): void {
  for (const k of [...sessCache.keys()]) if (k.startsWith(token + ":")) sessCache.delete(k);
}
async function deleteUpstreamSession(base: string, inst: InstanceConfig, token: string, instanceId: string): Promise<void> {
  invalidateSessions(token);
  if (!instanceId) return;
  await up(base, inst, "DELETE", "/api/v1/freebuff/session", token, undefined, { "x-freebuff-instance-id": instanceId }).catch(() => {});
}
async function createSession(base: string, inst: InstanceConfig, token: string, sessionModel: string, force = false): Promise<Session> {
  const key = token + ":" + sessionModel;
  if (!force) {
    const cached = sessCache.get(key);
    if (isUsableSession(cached)) return cached!;
    if (cached) sessCache.delete(key);
    const cur = await up(base, inst, "GET", "/api/v1/freebuff/session", token, undefined, DESKTOP_HEADERS);
    if (cur.status === 200 && cur.data?.status === "active" && cur.data?.instanceId) {
      const cm = cur.data.model;
      if (!cm || cm === sessionModel) {
        const s = normalizeSession(cur.data, sessionModel);
        if (isUsableSession(s)) { sessCache.set(key, s); return s; }
        return s;
      }
      await deleteUpstreamSession(base, inst, token, cur.data.instanceId);
    }
  }
  let unlockRetried = false;
  let r: UpResult | null = null;
  for (;;) {
    const instId = randomUUID();
    r = await up(base, inst, "POST", "/api/v1/freebuff/session", token, undefined, {
      "x-freebuff-model": sessionModel, "x-freebuff-instance-id": instId, "Content-Type": "application/json",
    });
    if (r.status === 200 && r.data?.status === "active" && r.data?.instanceId) {
      const s = normalizeSession(r.data, sessionModel);
      if (isUsableSession(s)) sessCache.set(key, s);
      return s;
    }
    if (r.status === 200 && r.data?.status === "queued" && r.data?.instanceId) {
      const instId2 = String(r.data.instanceId);
      for (let i = 0; i < 8; i++) {
        if (queuePollMs > 0) await sleep(queuePollMs);
        const q = await up(base, inst, "GET", "/api/v1/freebuff/session", token, undefined, { "x-freebuff-instance-id": instId2 });
        if (q.status === 200 && q.data?.status === "active") {
          const s = normalizeSession({ ...q.data, instanceId: q.data.instanceId || instId2 }, sessionModel);
          if (isUsableSession(s)) sessCache.set(key, s);
          return s;
        }
      }
      throw new Error("session stayed queued (retry later)");
    }
    if (r.status === 409 && !unlockRetried) {
      unlockRetried = true;
      const cur = await up(base, inst, "GET", "/api/v1/freebuff/session", token, undefined, DESKTOP_HEADERS);
      if (cur.status === 200 && cur.data?.instanceId) {
        await deleteUpstreamSession(base, inst, token, cur.data.instanceId);
        continue;
      }
      throw new Error("create session failed: 409 " + (r.text || "").slice(0, 200));
    }
    if (r.status === 409) throw new Error("create session failed: 409 " + (r.text || "").slice(0, 200));
    break;
  }
  if (r!.status === 410 || String(r!.data?.code ?? r!.data?.error?.code ?? "").includes("model_unavailable")) {
    throw new ModelUnavailableError(sessionModel, String(r!.data?.message || r!.data?.error || r!.text || "").slice(0, 200));
  }
  throw new Error(`create session failed: ${r!.status} ${(r!.text || "").slice(0, 300)}`);
}
async function startRun(base: string, inst: InstanceConfig, token: string, agentId: string, ancestors: string[] = []): Promise<string> {
  const r = await up(base, inst, "POST", "/api/v1/agent-runs", token, { action: "START", agentId, ancestorRunIds: ancestors });
  if (r.status !== 200 || !r.data?.runId) throw new Error(`start_run failed: ${r.status} ${r.text.slice(0, 200)}`);
  return String(r.data.runId);
}
async function startRunChain(base: string, inst: InstanceConfig, token: string, agentId: string): Promise<{ runId: string; childRunId: string }> {
  const key = token + ":" + agentId;
  const hit = runCache.get(key);
  if (hit && Date.now() - hit.ts < 10 * 60_000) return { runId: hit.runId, childRunId: hit.childRunId };
  const runId = await startRun(base, inst, token, agentId);
  const childRunId = await startRun(base, inst, token, CONTEXT_PRUNER_AGENT, [runId]);
  runCache.set(key, { runId, childRunId, ts: Date.now() });
  return { runId, childRunId };
}

export function freebuffStreamToClient(upstream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = "";
  const processLine = (line: string): string => {
    if (!line.startsWith("data:")) return line;
    const raw = line.slice(5).trim();
    if (!raw || raw === "[DONE]") return line;
    try { return "data: " + JSON.stringify(restoreWireToolNames(JSON.parse(raw))); } catch { return line; }
  };
  return new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) ctrl.enqueue(enc.encode(processLine(line.replace(/\r$/, "")) + "\n"));
        }
        buf += dec.decode();
        if (buf) for (const line of buf.split("\n")) if (line) ctrl.enqueue(enc.encode(processLine(line.replace(/\r$/, "")) + "\n"));
      } catch (e) {
        try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: String(e).slice(0, 200), type: "stream_error" } })}\n\n`)); } catch { /* 客户端已断开，写不进去 */ }
      } finally {
        try { ctrl.close(); } catch { /* 流已结束或已取消 */ }
        try { reader.releaseLock(); } catch { /* 读端已释放 */ }
      }
    },
  });
}

export async function aggregateFreebuffSSE(body: ReadableStream<Uint8Array>, model: string): Promise<any> {
  const text = await new Response(body).text();
  const id = `chatcmpl-${Date.now().toString(36)}`;
  let created = Math.floor(Date.now() / 1000), content = "", reasoning = "", finish: string | null = null, usage: any = null;
  const toolCalls: any[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === "[DONE]") continue;
    let ev: any; try { ev = restoreWireToolNames(JSON.parse(raw)); } catch { continue; }
    if (ev.id) { /* keep aggregate id? use upstream id? */ }
    if (ev.created) created = ev.created;
    if (ev.usage) usage = ev.usage;
    const ch = ev.choices?.[0];
    if (!ch) continue;
    if (ch.finish_reason) finish = ch.finish_reason;
    const d = ch.delta ?? {};
    if (typeof d.content === "string") content += d.content;
    if (typeof d.reasoning_content === "string") reasoning += d.reasoning_content;
    for (const tc of d.tool_calls ?? []) {
      const idx = tc.index ?? 0;
      if (!toolCalls[idx]) toolCalls[idx] = { id: tc.id ?? `call_${idx}`, type: "function", function: { name: tc.function?.name ?? "", arguments: "" } };
      if (tc.id) toolCalls[idx].id = tc.id;
      if (tc.function?.name) toolCalls[idx].function.name = tc.function.name;
      if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
    }
  }
  const msg: any = { role: "assistant", content };
  if (reasoning) msg.reasoning_content = reasoning;
  const calls = toolCalls.filter(Boolean);
  if (calls.length) msg.tool_calls = calls;
  return { id, object: "chat.completion", created, model, choices: [{ index: 0, message: msg, finish_reason: finish ?? (calls.length ? "tool_calls" : "stop") }], usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } };
}

export class FreebuffTemplate implements Template {
  readonly type = "freebuff";
  private base: string;
  private modelsList: string[];
  constructor(private cfg: TemplateConfig) {
    this.base = String(cfg.upstream ?? "https://www.codebuff.com").replace(/\/+$/, "");
    this.modelsList = cfg.models ?? MODEL_TABLE.map((m) => m.id);
  }
  models(): string[] { return this.modelsList; }

  async chat(model: string, body: Record<string, any>, _headers: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const modelId = model.startsWith("freebuff/") ? model.slice("freebuff/".length) : model;
    const mc = modelCfgOf(modelId);
    if (!mc) {
      return { status: 400, body: new Response(JSON.stringify({ error: { message: `Model not available: ${modelId}`, type: "unsupported_model" } }), { status: 400, headers: { "content-type": "application/json" } }).body, headers: { "content-type": "application/json" }, errorText: "unsupported_model" };
    }
    const token = instance.apiKey || instance.apiKeys?.[0] || "";
    if (!token) return { status: 502, body: null, errorText: "freebuff instance missing apiKey (FREEBUFF_TOKEN)" };
    const release = await acquireSerial(instance.id);
    try {
      return await this.chatSerial(modelId, mc, body, instance, token);
    } finally {
      release();
    }
  }

  private async chatSerial(modelId: string, mc: ModelCfg, body: Record<string, any>, instance: InstanceConfig, token: string): Promise<ChatResult> {
    const wantStream = body.stream === true;
    try {
      if (gapMs > 0) await sleep(gapMs);
      let sess = await createSession(this.base, instance, token, mc.session);
      let run;
      try {
        run = await startRunChain(this.base, instance, token, mc.agent);
      } catch (e) {
        // run cache 失效时清一次重试
        runCache.delete(token + ":" + mc.agent);
        run = await startRunChain(this.base, instance, token, mc.agent);
      }
      const chatOnce = async (s: Session): Promise<Response> => {
        const payload = buildUpstreamPayload(body, mc, s, run.runId, token);
        return fetchUp(this.base + "/api/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "User-Agent": SDK_UA,
            "x-freebuff-instance-id": s.instanceId,
          },
          body: JSON.stringify(payload),
        }, instance.proxy || "", { noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      };
      let resp = await chatOnce(sess);
      let errText = "";
      if (!resp.ok) {
        errText = await resp.text();
        const stale = resp.status === 428 || resp.status === 409 || (resp.status === 502 && (errText.includes("session_model_mismatch") || errText.includes("not valid for limited access")));
        if (stale) {
          await deleteUpstreamSession(this.base, instance, token, sess.instanceId);
          sess = await createSession(this.base, instance, token, mc.session, true);
          resp = await chatOnce(sess);
          if (!resp.ok) errText = await resp.text();
        }
      }
      if (!resp.ok) {
        if (resp.status === 410 || errText.includes("model_unavailable")) {
          const msg = `Model not available upstream: ${modelId}`;
          record(400, instance.template, msg, instance.id);
          return { status: 400, body: new Response(JSON.stringify({ error: { message: msg, type: "unsupported_model" } }), { status: 400, headers: { "content-type": "application/json" } }).body, headers: { "content-type": "application/json" }, errorText: msg };
        }
        const headers: Record<string, string> = {};
        const ra = resp.headers.get("retry-after"); if (ra) headers["retry-after"] = ra;
        else {
          const m = errText.match(/"retryAfterMs"\s*:\s*(\d+)/);
          if (m) headers["retry-after"] = String(Math.max(1, Math.ceil(Number(m[1]) / 1000)));
        }
        headers["content-type"] = resp.headers.get("content-type") ?? "application/json";
        record(resp.status, instance.template, errText.slice(0, 200), instance.id);
        return { status: resp.status, body: new Response(errText, { status: resp.status, headers }).body, headers, errorText: errText.slice(0, 1000) };
      }
      if (!resp.body) {
        record(502, instance.template, "empty upstream stream", instance.id);
        return { status: 502, body: null, errorText: "empty upstream stream", transport: true };
      }
      if (wantStream) {
        record(200, instance.template, undefined, instance.id);
        return { status: 200, body: freebuffStreamToClient(resp.body), headers: { "content-type": "text/event-stream; charset=utf-8" } };
      }
      const agg = await aggregateFreebuffSSE(resp.body, modelId);
      record(200, instance.template, undefined, instance.id);
      const s = JSON.stringify(agg);
      return { status: 200, body: new Response(s, { status: 200, headers: { "content-type": "application/json" } }).body, headers: { "content-type": "application/json" } };
    } catch (e) {
      if (e instanceof ModelUnavailableError) {
        record(400, instance.template, e.message, instance.id);
        return { status: 400, body: new Response(JSON.stringify({ error: { message: e.message, type: "unsupported_model" } }), { status: 400, headers: { "content-type": "application/json" } }).body, headers: { "content-type": "application/json" }, errorText: e.message };
      }
      const err = String((e as Error)?.message ?? e).slice(0, 300);
      record(502, instance.template, err, instance.id);
      log(instance.id, modelId, "error", err);
      return { status: 502, body: null, errorText: err, transport: true };
    }
  }
}

export const __test__ = {
  modelCfgOf,
  normalizeMessages,
  normalizeReasoningEffort,
  buildUpstreamPayload,
  restoreWireToolNames,
  traceSessionId,
  freebuffStreamToClient,
  aggregateFreebuffSSE,
  __setFetch,
  __setTimings,
  __resetCachesForTest,
};
