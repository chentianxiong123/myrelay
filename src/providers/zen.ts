import { loadJson, projectRoot } from "../config.ts";
import { join } from "node:path";
import type { ChatResult, Provider } from "../provider.ts";
import { Sessions } from "../session.ts";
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
  private sessions = new Sessions();

  constructor(private cfg: ProviderConfig) {
    const tpl = loadJson<{ h: Record<string, string>; b: string }>(
      cfg.template ?? "wire_meta.json",
      { h: {}, b: "{}" },
    );
    // 模板里的 body 可能是字符串（抓包原样）也可能是对象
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

  async chat(model: string, body: Record<string, any>): Promise<ChatResult> {
    const sid = this.sessions.get(body.messages);
    const headers: Record<string, string> = {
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
        headers,
        body: JSON.stringify(this.wireBody(model, body)),
        // Bun: 不需要 duplex，POST body 是字符串
      });
    } catch (e) {
      log("zen", model, "fetch-error", String(e).slice(0, 120));
      return { status: 502, body: null };
    }

    const ms = Date.now() - t0;
    log("zen", model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`);

    if (resp.status !== 200) this.sessions.drop(body.messages);

    const h: Record<string, string> = {};
    const ct = resp.headers.get("content-type");
    if (ct) h["content-type"] = ct;

    return { status: resp.status, body: resp.body, headers: h };
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}

// 供 openai.ts 等复用模板路径解析
export function templatePath(name: string): string {
  return join(projectRoot(), name);
}