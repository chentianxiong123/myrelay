import { createHash } from "node:crypto";
import { loadJson } from "../config.ts";
import type { ChatResult, Provider } from "../provider.ts";
import { zenSessionId, mintSession, nativeSession } from "../session.ts";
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
 * 按会话身份缓存 zen session。
 *
 * KEY  = zenSessionId 解析出的身份（4 级优先级，确定性）
 * VALUE = mintSession() 铸造的**真实时间戳** ses_ id
 *
 * 为什么 value 不能用 translateSessionId（9router 的做法）：
 *   SESSION_TIME_MASK 只有 36 bit，而 nowMs*0x1000 需要 ~51 bit。截断后前缀
 *   高位形态与真 CLI 完全不同，上游解码即拒 —— 实测连发 3 次全 429，
 *   真实时间戳版本 200。9router 的 zen 执行器跑的是 /zen/v1/responses，
 *   不是 /inference/v1，所以它在 9router 那边没事。
 *
 * 缓存仍需保留：身份确定性 ≠ value 可确定性重算。
 */
class StableZenSessions {
  private d = new Map<string, { sid: string; ts: number }>();

  constructor(private ttlMs = 2 * 60 * 60 * 1000, private max = 1000) {}

  get(body: Record<string, any>, headers?: Record<string, string>): [string, string, string] {
    // native header 最高优先：客户端自带的合法 ses_ 直接沿用
    const native = nativeSession(headers);
    if (native) return [native, "native", "client"];

    const { sessionId: key, via, source } = zenSessionId({
      headers,
      body,
      connectionId: identityKey(headers),
      scope: "opencode-zen",
    });
    const rec = this.d.get(key);
    if (rec && Date.now() - rec.ts < this.ttlMs) return [rec.sid, via, source];

    const sid = mintSession();
    this.d.set(key, { sid, ts: Date.now() });
    if (this.d.size > this.max) this.d.delete(this.d.keys().next().value!);
    return [sid, via, source];
  }
}

/**照 9router `opencode.js` 的 `identityKey`：
 * connectionId → auth 摘要 → 常量 "default"。
 *
 * 永远返回一个**稳定**值（绝不 undefined），否则 deriveSessionId 会退化成随机。
 */
function identityKey(headers?: Record<string, string>): string {
  if (!headers) return "zen:default";
  const auth = headers["authorization"] ?? headers["x-api-key"] ?? "";
  if (auth.trim()) {
    return `zen:auth:${createHash("sha256").update(auth).digest("hex").slice(0, 32)}`;
  }
  return "zen:default";
}

/**
 *
 * 两个硬条件，缺一不可（见 poc/README.md 的 37 行消融矩阵）：
 *   1. TLS ClientHello 必须是 Bun 那一套 cipher list → 用 Bun 跑，天然满足
 *   2. body 必须带逐字一致的官方 CLI system prompt + stream:true
 * 429 FreeUsageLimitError 是误导性报错：实际是网关指纹拒绝，不是额度耗尽。
 *
 * session 用确定性派生，无缓存 —— 同身份永远同 id，进程重启也不丢。
 */
export class ZenProvider implements Provider {
  readonly kind = "zen";
  private baseBody: Record<string, any>;
  private system: string;
  private modelsList: string[];
  private ua: string;
  private upstream: string;
  private sessions = new StableZenSessions();

  constructor(private cfg: ProviderConfig) {
    const tpl = loadJson<{ h: Record<string, string>; b: string }>(
      cfg.template ?? "wire_meta.json",
      { h: {}, b: "{}" },
    );
    this.baseBody = typeof tpl.b === "string" ? JSON.parse(tpl.b) : tpl.b;
    this.system = this.baseBody.messages?.[0]?.content ?? "";
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
    this.ua = cfg.user_agent ?? "opencode/latest/2.2.3/cli";
    this.upstream = (cfg.upstream ?? "https://opencode.ai/inference/openai/v1").replace(/\/$/, "");
  }

  models(): string[] {
    return this.modelsList;
  }

  /** 用官方抓包 body 为骨架，只替换 model / stream / max_tokens / messages。 */
  private wireBody(model: string, body: Record<string, any>): Record<string, any> {
    const b: Record<string, any> = structuredClone(this.baseBody);
    b.model = model.startsWith("opencode/") ? model.slice("opencode/".length) : model;
    b.stream = true;
    b.max_tokens = body.max_tokens ?? b.max_tokens ?? 32000;

    const msgs: Record<string, any>[] = [{ role: "system", content: this.system }];
    for (const m of (body.messages ?? []) as Record<string, any>[]) {
      if (m.role === "system" || m.role === "developer") continue;
      msgs.push(m);
    }
    b.messages = msgs;
    return b;
  }

  async chat(
    model: string,
    body: Record<string, any>,
    headers?: Record<string, string>,
  ): Promise<ChatResult> {
    const [sid, via, source] = this.sessions.get(body, headers);
    const h: Record<string, string> = {
      "content-type": "application/json",
      authorization: "Bearer public",
      "user-agent": this.ua,
      "x-opencode-client": "cli",
      "x-opencode-project": "global",
      "x-opencode-session": sid,
      "x-opencode-session-id": sid,
      accept: "*/*",
    };

    const t0 = Date.now();
    let resp: Response;
    try {
      resp = await fetch(`${this.upstream}/chat/completions`, {
        method: "POST",
        headers: h,
        body: JSON.stringify(this.wireBody(model, body)),
      });
    } catch (e) {
      log("zen", model, "fetch-error", String(e).slice(0, 120));
      return { status: 502, body: null };
    }

    const ms = Date.now() - t0;
    log("zen", model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`, `sess=${via}:${source}`, sid.slice(0, 13));

    const out: Record<string, string> = {};
    const ct = resp.headers.get("content-type");
    if (ct) out["content-type"] = ct;

    return { status: resp.status, body: resp.body, headers: out };
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}