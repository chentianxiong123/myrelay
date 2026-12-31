import {
  buildChatBody,
  buildRequestHeaders,
  buildRequestHeadersV1,
  createIdentityFromSeed,
  isTitleRequest,
} from "../opencode/cli/request.ts";
import { canonicalSessionID, newMessageID, stableProjectID } from "../opencode/cli/identity.ts";
import { restoreResponseStream } from "../opencode/fingerprint.ts";
import { netFetch } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import { upstreamHeaders } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { providerLog } from "./log.ts";

const log = providerLog("opencodezen");

const DEFAULT_MODELS = [
  "big-pickle", "mimo-v2.6-flash-free", "deepseek-v4.1-flash-free",
  "iceman-free", "beam-free", "flint-40b-free",
  "nemotron-3.5-super-vl-free", "jev-1.13-free", "nemotron-3.5-lightning-free",
  "hy4-flash-free", "seaglass-alpha-free",
];

/**
 * opencodezen 模板 —— 自带官方 CLI 指纹构造（<env> system + 13 官方工具 + 工具改名/NBSP）。
 * 同一个模板可以跑多个实例：每个实例带自己的 proxy / apiKey / session 种子。
 *
 * 免费层 Bearer public 即可；实例的 apiKey 非空则覆盖（付费模型）。
 */
export class OpencodeZenTemplate implements Template {
  readonly type = "opencodezen";
  private modelsList: string[];
  private upstream: string;
  private zenUpstream: string;
  private client: string;
  private version: string;

  constructor(private cfg: TemplateConfig) {
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
    this.upstream = (cfg.upstream ?? "https://opencode.ai/inference/openai/v1").replace(/\/$/, "");
    this.zenUpstream = (String((cfg as any).zen_upstream ?? "https://opencode.ai/zen/v1")).replace(/\/$/, "");
    const ua = cfg.user_agent ?? "opencode/latest/2.3.0/cli";
    const m = ua.match(/opencode\/[^/]+\/([^/]+)\/([^/]+)/);
    this.version = m?.[1] ?? "2.1.1";
    this.client = m?.[2] ?? "cli";
  }

  models(): string[] { return this.modelsList; }

  async chat(
    model: string,
    body: Record<string, any>,
    headers: Record<string, string> | undefined,
    instance: InstanceConfig,
  ): Promise<ChatResult> {
    const modelId = model.startsWith("opencode/") ? model.slice("opencode/".length) : model;
    const request: Record<string, any> = { ...body, model: modelId };

    // session 身份（对齐最新参考实现）：
    //   root 会话：客户端显式 session 头（官方 id 原样透传，否则 canonical 重编码）
    //   子会话：x-opencode-session-id；父会话：x-parent-session-id / x-opencode-parent-session-id
    //   其它信号回退到「system prompt + 首条 user 文本」保持同一对话稳定
    const h = (headers ?? {}) as Record<string, string>;
    const lower: Record<string, string> = {};
    for (const [k, v] of Object.entries(h)) lower[k.toLowerCase()] = v;
    const firstText = (role: "system" | "user") => {
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const m = msgs.find((x: any) => x?.role === role);
      if (!m) return "";
      if (typeof m.content === "string") return m.content;
      if (Array.isArray(m.content)) {
        const t = m.content.find((p: any) => typeof p?.text === "string");
        return t?.text ?? "";
      }
      return "";
    };
    const claudeSession = (() => {
      const uid = (body as any)?.metadata?.user_id;
      if (typeof uid !== "string") return "";
      const m = uid.match(/_session_([0-9A-Fa-f-]{36})$/);
      return m?.[1] ?? "";
    })();
    const conversationSeed = [firstText("system"), firstText("user")].filter(Boolean).join("\0");
    const seed =
      lower["x-opencode-session"] ||
      lower["x-opencode-session-id"] ||
      lower["x-session-affinity"] ||
      lower["x-session-id"] ||
      lower["session_id"] ||
      lower["conversation-id"] ||
      lower["conversation_id"] ||
      (body as any)?.conversation_id ||
      (body as any)?.metadata?.session_id ||
      claudeSession ||
      (firstText("user") || firstText("system")
        ? conversationSeed
        : instance.name || "myrelay:default");

    // project：客户端显式 x-opencode-project / metadata.project_id 保留（非形状则哈希成 40hex）；
    // 未提供时 createIdentityFromSeed 默认每次请求随机新 40hex（对齐最新免费层记账）。
    const tier = resolveOpenCodeTier(instance.apiKey);
    const rawProject = lower["x-opencode-project"] || (body as any)?.metadata?.project_id;
    let projectID: string | undefined;
    if (typeof rawProject === "string" && rawProject.trim()) {
      const p = rawProject.trim();
      projectID = p === "global" || /^[0-9a-f]{40}$/.test(p) ? p : stableProjectID(p);
    }
    const childRaw = lower["x-opencode-session-id"];
    const parentRaw = lower["x-parent-session-id"] || lower["x-opencode-parent-session-id"];
    const identity = createIdentityFromSeed(String(seed), {
      client: "cli",
      version: tier.zen ? "1.19.3" : this.version,
      ...(projectID ? { projectID } : {}),
      ...(childRaw ? { childSessionID: canonicalSessionID(String(childRaw)) } : {}),
      ...(parentRaw ? { parentSessionID: canonicalSessionID(String(parentRaw)) } : {}),
    });
    const built = buildChatBody(request as any, { v1: tier.zen });
    const wireHeaders = tier.zen
      ? buildRequestHeadersV1({
          apiKey: tier.apiKey, identity, messageID: newMessageID(), json: true,
        })
      : buildRequestHeaders({ apiKey: tier.apiKey, identity, json: true });

    const url = `${tier.zen ? this.zenUpstream : this.upstream}/chat/completions`;
    const t0 = Date.now();
    let resp: Response;
    let via: string | null = null;
    try {
      const result = await netFetch(url, {
        method: "POST", headers: wireHeaders, body: JSON.stringify(built.body),
      }, instance.proxy || "", { noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      resp = result.response;
      via = result.via;
    } catch (e) {
      const err = String(e).slice(0, 120);
      log(instance.id, model, "fetch-error", err);
      record(502, instance.template, err, instance.id);
      return { status: 502, body: null, errorText: err, transport: true };
    }
    // 标题生成请求被上游 429/403 拒绝时，本地用首条 user 文本生成标题返回 200
    // （对齐最新参考：标题是装饰性请求，不该把额度/限流错误透传给客户端）
    if ((resp.status === 429 || resp.status === 403) && isTitleRequest(request as any)) {
      await resp.body?.cancel().catch(() => {});
      const title = fallbackTitleFromBody(request);
      log(instance.id, model, "title-fallback", `${resp.status} -> 200`);
      record(200, instance.template, undefined, instance.id);
      return titleChatResult(modelId, title, body.stream === true);
    }

    const ms = Date.now() - t0;
    log(instance.id, model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`,
      identity.sessionID.slice(0, 13), via ? `via=${via.slice(0, 32)}` : "direct");

    const out: Record<string, string> = upstreamHeaders(resp);

    // 工具名还原：ToolRenames.resolve() → map.get() 适配
    const renameView = new Map<string, string>();
    for (const wire of built.toolNames.keys()) renameView.set(wire, built.toolNames.resolve(wire));

    record(resp.status, instance.template, undefined, instance.id);
    return {
      status: resp.status,
      body: restoreResponseStream(resp.body, renameView),
      headers: out,
    };
  }

  /** OpenAI 兼容嵌入：转发到上游 /embeddings（走实例的出口/代理），透传响应。 */
  async embed(
    model: string,
    body: Record<string, unknown>,
    instance: InstanceConfig,
  ): Promise<ChatResult> {
    const modelId = model.startsWith("opencode/") ? model.slice("opencode/".length) : model;
    const request: Record<string, unknown> = { ...body, model: modelId };
    const url = `${this.upstream}/embeddings`;
    const t0 = Date.now();
    let resp: Response;
    let via: string | null = null;
    try {
      const result = await netFetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${instance.apiKey || "public"}`,
        },
        body: JSON.stringify(request),
      }, instance.proxy || "", { noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      resp = result.response;
      via = result.via;
    } catch (e) {
      const err = String(e).slice(0, 120);
      log(instance.id, model, "embed-fetch-error", err);
      record(502, instance.template, err, instance.id);
      return { status: 502, body: null, errorText: err, transport: true };
    }
    const ms = Date.now() - t0;
    log(instance.id, model, "embed-status", resp.status, `${(ms / 1000).toFixed(2)}s`, via ? `via=${via.slice(0, 32)}` : "direct");
    record(resp.status, instance.template, undefined, instance.id);
    const out: Record<string, string> = upstreamHeaders(resp);
    return { status: resp.status, body: resp.body, headers: out };
  }
}

export function resolveOpenCodeTier(rawKey: string | undefined): { zen: boolean; apiKey: string } {
  const k = String(rawKey ?? "").trim();
  if (!k || k === "public") return { zen: false, apiKey: "public" };
  if (k.startsWith("zen:")) {
    const rest = k.slice("zen:".length).trim();
    if (rest) return { zen: true, apiKey: rest };
  }
  if (k.startsWith("go:")) {
    const rest = k.slice("go:".length).trim();
    return rest ? { zen: true, apiKey: rest } : { zen: false, apiKey: "public" };
  }
  if ((k.startsWith("sk-") || k.startsWith("oc_sk-") || k.startsWith("oc_sk_")) && k.length > 15) {
    return { zen: true, apiKey: k };
  }
  return { zen: false, apiKey: "public" };
}

/** 从请求正文首条 user/system 文本生成一个短标题 */
function fallbackTitleFromBody(body: Record<string, any>): string {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  let text = "";
  for (const m of msgs) {
    if (!m || !["user", "system", "developer"].includes(String(m.role))) continue;
    if (typeof m.content === "string") { text = m.content; break; }
    if (Array.isArray(m.content)) {
      const p = m.content.find((x: any) => typeof x?.text === "string");
      if (p) { text = p.text; break; }
    }
  }
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  return (clean.length > 60 ? clean.slice(0, 57).trimEnd() + "..." : clean) || "New conversation";
}

/** 构造与 opencode 转发路径兼容的本地标题响应（SSE 或 JSON） */
function titleChatResult(model: string, title: string, wantStream: boolean): ChatResult {
  const created = Math.floor(Date.now() / 1000);
  const id = `chatcmpl-title-${Date.now().toString(36)}`;
  if (!wantStream) {
    const obj = {
      id, object: "chat.completion", created, model,
      choices: [{ index: 0, message: { role: "assistant", content: title }, finish_reason: "stop" }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    };
    return {
      status: 200,
      body: new Response(JSON.stringify(obj), { status: 200, headers: { "content-type": "application/json" } }).body,
      headers: { "content-type": "application/json" },
    };
  }
  const chunk1 = { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { role: "assistant", content: title }, finish_reason: null }] };
  const chunk2 = { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } };
  const sse = `data: ${JSON.stringify(chunk1)}\n\ndata: ${JSON.stringify(chunk2)}\n\ndata: [DONE]\n\n`;
  return {
    status: 200,
    body: new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }).body,
    headers: { "content-type": "text/event-stream" },
  };
}
