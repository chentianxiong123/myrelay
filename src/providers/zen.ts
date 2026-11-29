import { loadJson } from "../config.ts";
import type { ChatResult, Provider } from "../provider.ts";
import { mintSession, resolveSessionIdentity } from "../session.ts";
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

interface StableEntry {
  sid: string;
  ts: number;
}

/**
 * 按会话身份稳定复用 zen session。
 *
 * 身份由 resolveSessionIdentity 的 4 级优先级决定；session 由 mintSession 铸造。
 * 上游非 200 时丢弃该身份的 session，下次重铸。
 */
class StableZenSessions {
  private d = new Map<string, StableEntry>();

  constructor(private ttlMs = 3600_000, private max = 1000) {}

  /**
   * 取 session。返回 [sid, 铸造来源]。
   * 铸出来的 id 仍是 OpenCode 的 ses_ 形状——只有形状合法，上游才认。
   */
  get(
    body: Record<string, any>,
    headers?: Record<string, string>,
  ): [string, string] {
    const identity = resolveSessionIdentity({ headers, body, ttlMs: this.ttlMs });
    const key = identity.sessionId;

    const rec = this.d.get(key);
    if (rec && Date.now() - rec.ts < this.ttlMs) return [rec.sid, identity.source];

    const sid = mintSession();
    this.d.set(key, { sid, ts: Date.now() });
    if (this.d.size > this.max) this.d.delete(this.d.keys().next().value!);
    return [sid, identity.source];
  }

  drop(body: Record<string, any>, headers?: Record<string, string>): void {
    const identity = resolveSessionIdentity({ headers, body, ttlMs: this.ttlMs });
    this.d.delete(identity.sessionId);
  }
}

/**
 * OpenCode Zen 免费层。
 *
 * 两个硬条件，缺一不可（见 poc/README.md 的 37 行消融矩阵）：
 *   1. TLS ClientHello 必须是 Bun 那一套 cipher list → 用 Bun 跑，天然满足
 *   2. body 必须带逐字一致的官方 CLI system prompt + stream:true
 * 429 FreeUsageLimitError 是误导性报错：实际是网关指纹拒绝，不是额度耗尽。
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
    const [sid, source] = this.sessions.get(body, headers);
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
    log("zen", model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`, `sess=${source}`);

    if (resp.status !== 200) this.sessions.drop(body, headers);

    const out: Record<string, string> = {};
    const ct = resp.headers.get("content-type");
    if (ct) out["content-type"] = ct;

    return { status: resp.status, body: resp.body, headers: out };
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}