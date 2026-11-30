import {
  buildChatBody,
  buildRequestHeaders,
  createIdentityFromSeed,
  createIdentity,
  ToolRenames,
} from "../opencode-cli/request.ts";
import { restoreResponseStream } from "../opencode.ts";
import { withUsageCapture } from "../usage-capture.ts";
import { recordRequest, updateUsage } from "../stats.ts";
import { loadJson } from "../config.ts";
import { selectRoute, fetchViaRoute, markRouteFailed, type RouteConfig } from "../proxy.ts";
import type { ChatResult, Provider } from "../provider.ts";
import type { ProviderConfig } from "../config.ts";

const DEFAULT_MODELS = [
  "big-pickle",
  "mimo-v2.6-flash-free",
  "deepseek-v4.1-flash-free",
  "iceman-free",
  "beam-free",
  "flint-40b-free",
  "nemotron-3.5-super-vl-free",
  "jev-1.13-free",
  "nemotron-3.5-lightning-free",
  "hy4-flash-free",
  "seaglass-alpha-free",
];

/**
 * Zen provider —— 对齐 coferkim/Opencode-Relay 的官方 CLI 指纹构造。
 *
 * 核心（见 docs/OPENCODE-429-排查记录.md）：
 *   buildChatBody  = <env> system 块 + 13 官方工具 + 客户端工具改名/NBSP + 历史引用重命名
 *   buildRequestHeaders = 4 session header 同值 + 40hex project + trace + 无 x-opencode-request
 *   身份种子 = 客户端 session / 首条 user / 连接 —— 映射到 canonicalSessionID（最近时间戳）
 *
 * 免费层用 Bearer public 即可，不需要 key；配了 api_key 则覆盖（付费模型用）。
 */
export class ZenProvider implements Provider {
  readonly kind = "zen";
  private modelsList: string[];
  private upstream: string;
  private client: string;
  private version: string;

  constructor(private cfg: ProviderConfig, private proxyConfig?: RouteConfig) {
    // 兼容旧配置：template/wire_meta 不再需要（新逻辑自带官方 env 块）
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
    this.upstream = (cfg.upstream ?? "https://opencode.ai/inference/openai/v1").replace(/\/$/, "");
    const ua = cfg.user_agent ?? "opencode/latest/2.1.1/cli";
    const m = ua.match(/opencode\/[^/]+\/([^/]+)\/([^/]+)/);
    this.version = m?.[1] ?? "2.1.1";
    this.client = m?.[2] ?? "cli";
  }

  models(): string[] {
    return this.modelsList;
  }

  async chat(
    model: string,
    body: Record<string, any>,
    headers?: Record<string, string>,
  ): Promise<ChatResult> {
    const modelId = model.startsWith("opencode/") ? model.slice("opencode/".length) : model;
    const request: Record<string, any> = { ...body, model: modelId };

    // 客户端 session key（用于 sticky 选路 + session 复用）
    const h = (headers ?? {}) as Record<string, string>;
    const lower: Record<string, string> = {};
    for (const [k, v] of Object.entries(h)) lower[k.toLowerCase()] = v;
    const clientSession =
      lower["x-session-id"] ||
      lower["x-opencode-session"] ||
      (Array.isArray(body.messages)
        ? (body.messages.find((x: any) => x?.role === "user")?.content as string) || ""
        : "") ||
      "myrelay:default";

    // 选路：一条 connection 决定身份(public/key) + session 种子 + 出口(直连/代理)
    const route = selectRoute(this.proxyConfig, modelId, "zen", String(clientSession));
    const auth = route?.auth ?? this.cfg.api_key ?? "public";
    const seed = route?.sessionSeed || String(clientSession);

    const identity = createIdentityFromSeed(String(seed), {
      client: this.client,
      version: this.version,
    });

    const built = buildChatBody(request as any);
    const wireHeaders = buildRequestHeaders({ apiKey: auth, identity, json: true });

    const url = `${this.upstream}/chat/completions`;
    const t0 = Date.now();
    let resp: Response;
    let via: string | null = null;
    let routeId: string | null = route?.connection.id ?? null;
    try {
      const result = await fetchViaRoute(url, {
        method: "POST",
        headers: wireHeaders,
        body: JSON.stringify(built.body),
      }, route ?? {
        connection: { id: "default" }, auth, sessionSeed: null,
        proxyUrl: null, strict: false, via: null,
      });
      resp = result.response;
      via = result.via;
    } catch (e) {
      log("zen", model, "fetch-error", String(e).slice(0, 120));
      // 健康策略：标记该路失败，冷却后续请求
      if (route) markRouteFailed(route.connection.id, this.proxyConfig?.cooldownMs);
      return { status: 502, body: null };
    }

    // 上游 429/403 也标记该路（health 策略会暂时避开它）
    if (route && (resp.status === 429 || resp.status === 403)) {
      markRouteFailed(route.connection.id, this.proxyConfig?.cooldownMs);
    }

    const ms = Date.now() - t0;
    log(
      "zen", model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`,
      identity.sessionID.slice(0, 13),
      `route=${routeId}`,
      via ? `via=${via.slice(0, 40)}` : "direct",
    );

    const out: Record<string, string> = {};
    const ct = resp.headers.get("content-type");
    if (ct) out["content-type"] = ct;

    // ToolRenames 用 resolve() 做“wire 名 -> 客户端原名”的还原（含 mcp_ 前缀与官方别名）。
    // 我们的 restoreResponseStream 用 map.get()，这里包装一层适配。
    const renameView = new Map<string, string>();
    for (const wire of built.toolNames.keys()) renameView.set(wire, built.toolNames.resolve(wire));

    // 统计：先记一条基础日志，拿到 id；SSE usage 到达后回填 token/缓存数
    const logId = recordRequest({
      model: modelId,
      provider: "zen",
      route: routeId ?? "default",
      status: resp.status,
      durationMs: ms,
      session: identity.sessionID.slice(0, 13),
      via: via ?? "direct",
      stream: body.stream !== false,
    });
    const restored = withUsageCapture(
      restoreResponseStream(resp.body, renameView),
      (u) => updateUsage(logId, u),
    );
    return { status: resp.status, body: restored, headers: out };
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}
