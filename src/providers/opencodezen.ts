import {
  buildChatBody,
  buildRequestHeaders,
  createIdentityFromSeed,
} from "../opencode-cli/request.ts";
import { restoreResponseStream } from "../opencode.ts";
import { netFetch } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";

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
  private client: string;
  private version: string;

  constructor(private cfg: TemplateConfig) {
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
    this.upstream = (cfg.upstream ?? "https://opencode.ai/inference/openai/v1").replace(/\/$/, "");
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

    // session 身份：客户端 header > 实例的 session 种子 > 首条 user 文本 > 默认
    const h = (headers ?? {}) as Record<string, string>;
    const lower: Record<string, string> = {};
    for (const [k, v] of Object.entries(h)) lower[k.toLowerCase()] = v;
    const seed =
      lower["x-session-id"] ||
      lower["x-opencode-session"] ||
      instance.name ||
      (Array.isArray(body.messages)
        ? (body.messages.find((x: any) => x?.role === "user")?.content as string) || ""
        : "") ||
      "myrelay:default";

    const identity = createIdentityFromSeed(String(seed), {
      client: this.client, version: this.version,
    });
    const built = buildChatBody(request as any);
    const wireHeaders = buildRequestHeaders({
      apiKey: instance.apiKey || "public", identity, json: true,
    });

    const url = `${this.upstream}/chat/completions`;
    const t0 = Date.now();
    let resp: Response;
    let via: string | null = null;
    try {
      const result = await netFetch(url, {
        method: "POST", headers: wireHeaders, body: JSON.stringify(built.body),
      }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      resp = result.response;
      via = result.via;
    } catch (e) {
      const err = String(e).slice(0, 120);
      log(instance.id, model, "fetch-error", err);
      record(502, this.type, err, instance.id);
      return { status: 502, body: null };
    }

    const ms = Date.now() - t0;
    log(instance.id, model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`,
      identity.sessionID.slice(0, 13), via ? `via=${via.slice(0, 32)}` : "direct");

    const out: Record<string, string> = {};
    const ct = resp.headers.get("content-type");
    if (ct) out["content-type"] = ct;

    // 工具名还原：ToolRenames.resolve() → map.get() 适配
    const renameView = new Map<string, string>();
    for (const wire of built.toolNames.keys()) renameView.set(wire, built.toolNames.resolve(wire));

    record(resp.status, this.type, undefined, instance.id);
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
      }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      resp = result.response;
      via = result.via;
    } catch (e) {
      const err = String(e).slice(0, 120);
      log(instance.id, model, "embed-fetch-error", err);
      record(502, this.type, err, instance.id);
      return { status: 502, body: null };
    }
    const ms = Date.now() - t0;
    log(instance.id, model, "embed-status", resp.status, `${(ms / 1000).toFixed(2)}s`, via ? `via=${via.slice(0, 32)}` : "direct");
    record(resp.status, this.type, undefined, instance.id);
    const out: Record<string, string> = {};
    const ct = resp.headers.get("content-type");
    if (ct) out["content-type"] = ct;
    return { status: resp.status, body: resp.body, headers: out };
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}
