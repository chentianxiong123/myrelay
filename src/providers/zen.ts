import {
  buildChatBody,
  buildRequestHeaders,
  createIdentityFromSeed,
  ToolRenames,
} from "../opencode-cli/request.ts";
import { restoreResponseStream } from "../opencode.ts";
import { netFetch } from "../net.ts";
import { recordRequest } from "../stats.ts";
import type { ChatResult, Provider } from "../provider.ts";
import type { ProviderConfig } from "../config.ts";

const DEFAULT_MODELS = [
  "big-pickle", "mimo-v2.6-flash-free", "deepseek-v4.1-flash-free",
  "iceman-free", "beam-free", "flint-40b-free",
  "nemotron-3.5-super-vl-free", "jev-1.13-free", "nemotron-3.5-lightning-free",
  "hy4-flash-free", "seaglass-alpha-free",
];

/**
 * OpenCode provider —— 完全自包含，想反代 opencode 就用它。
 *
 * 自带：CLI 指纹构造（<env> system + 13 官方工具 + 工具改名）、
 *       session 身份派生、TLS 指纹代理（net.ts 的 wreq-js）。
 * 不依赖任何全局路由/选池抽象。未来加 workbuddy/qoder 就另起一个独立文件。
 *
 * 免费层 Bearer public 即可；cfg.api_key 覆盖（付费模型）；cfg.proxy 是它自己的出口代理。
 */
export class ZenProvider implements Provider {
  readonly kind = "zen";
  private modelsList: string[];
  private upstream: string;
  private client: string;
  private version: string;
  private proxy: string;

  constructor(private cfg: ProviderConfig) {
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
    this.upstream = (cfg.upstream ?? "https://opencode.ai/inference/openai/v1").replace(/\/$/, "");
    const ua = cfg.user_agent ?? "opencode/latest/2.1.1/cli";
    const m = ua.match(/opencode\/[^/]+\/([^/]+)\/([^/]+)/);
    this.version = m?.[1] ?? "2.1.1";
    this.client = m?.[2] ?? "cli";
    this.proxy = cfg.proxy ?? "";
  }

  models(): string[] { return this.modelsList; }

  async chat(
    model: string,
    body: Record<string, any>,
    headers?: Record<string, string>,
  ): Promise<ChatResult> {
    const modelId = model.startsWith("opencode/") ? model.slice("opencode/".length) : model;
    const request: Record<string, any> = { ...body, model: modelId };

    // session 身份：客户端 x-session-id / x-opencode-session > 首条 user 文本 > 默认
    const h = (headers ?? {}) as Record<string, string>;
    const lower: Record<string, string> = {};
    for (const [k, v] of Object.entries(h)) lower[k.toLowerCase()] = v;
    const seed =
      lower["x-session-id"] ||
      lower["x-opencode-session"] ||
      (Array.isArray(body.messages)
        ? (body.messages.find((x: any) => x?.role === "user")?.content as string) || ""
        : "") ||
      "myrelay:default";

    const identity = createIdentityFromSeed(String(seed), {
      client: this.client, version: this.version,
    });
    const built = buildChatBody(request as any);
    const wireHeaders = buildRequestHeaders({
      apiKey: this.cfg.api_key || "public", identity, json: true,
    });

    const url = `${this.upstream}/chat/completions`;
    const t0 = Date.now();
    let resp: Response;
    let via: string | null = null;
    try {
      const result = await netFetch(url, {
        method: "POST", headers: wireHeaders, body: JSON.stringify(built.body),
      }, this.proxy);
      resp = result.response;
      via = result.via;
    } catch (e) {
      log("opencode", model, "fetch-error", String(e).slice(0, 120));
      recordRequest({ model: modelId, route: "opencode", status: 502, durationMs: Date.now() - t0 });
      return { status: 502, body: null };
    }

    const ms = Date.now() - t0;
    log("opencode", model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`,
      identity.sessionID.slice(0, 13), via ? `via=${via.slice(0, 32)}` : "direct");

    const out: Record<string, string> = {};
    const ct = resp.headers.get("content-type");
    if (ct) out["content-type"] = ct;

    // 工具名还原：ToolRenames.resolve() → map.get() 适配
    const renameView = new Map<string, string>();
    for (const wire of built.toolNames.keys()) renameView.set(wire, built.toolNames.resolve(wire));

    // 轻量记录：只成功/失败
    recordRequest({ model: modelId, route: "opencode", status: resp.status, durationMs: ms });
    return {
      status: resp.status,
      body: restoreResponseStream(resp.body, renameView),
      headers: out,
    };
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}
