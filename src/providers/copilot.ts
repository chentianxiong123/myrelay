/**
 * copilot 模板 —— GitHub Copilot（GitHub OAuth 登录 → Copilot 短期 token → OpenAI 兼容接口）。
 *
 * 协议参考：
 *   - whtsky/copilot2api（Go）：auth/device_flow.go、auth/token.go、internal/copilot/headers.go
 *   - StarryKira/copilot2api-go（GitHub Device Flow + 多账号）
 *
 * 流程：
 *   1) GitHub Device Flow（oauth-device.ts 的 copilot 定义）拿 GitHub access token，存实例 apiKey；
 *   2) 请求前用 GitHub token 换 Copilot 短期 token：
 *        GET https://api.github.com/copilot_internal/v2/token
 *        Authorization: Bearer <githubToken> + User-Agent GitHubCopilotChat/0.58.0
 *      → { token, expires_at, refresh_in, endpoints: { api } }
 *   3) token 形如 "tid=...;exp=...;proxy-ep=proxy.individual.githubcopilot.com;..."，
 *      proxy. 换成 api. 得到 base URL（回退 endpoints.api / api.individual.githubcopilot.com）；
 *   4) POST {base}/chat/completions，带 Copilot 客户端头（Editor-Version / Copilot-Integration-Id 等）。
 *
 * Copilot token 仅内存缓存（不落盘），到期前 5 分钟自动刷新。
 */
import { randomBytes } from "node:crypto";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import { upstreamHeaders } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { providerLog } from "./log.ts";

const log = providerLog("copilot");

export const DEFAULT_MODELS = [
  "gpt-5.3-codex",
  "gpt-5.6-luna",
  "gpt-5.6-sol",
  "claude-sonnet-4.6",
  "claude-opus-4.6",
  "claude-haiku-4.5",
];

const COPILOT_TOKEN_URL = "https://api.github.com/copilot_internal/v2/token";
const DEFAULT_BASE_URL = "https://api.individual.githubcopilot.com";
const COPILOT_USER_AGENT = "GitHubCopilotChat/0.58.0";
const EDITOR_VERSION = "vscode/1.120.0";
const EDITOR_PLUGIN_VERSION = "copilot-chat/0.58.0";
const COPILOT_API_VERSION = "2026-06-01";
/** 提前 5 分钟刷新（与 whtsky/copilot2api 的 IsTokenUsable 一致） */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

interface CachedCopilotToken {
  token: string;
  baseUrl: string;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedCopilotToken>();

let fetchUp: (url: string, init: RequestInit, proxy?: string, opts?: any) => Promise<Response> = fetchVia;
export function __setFetch(fn: typeof fetchUp): void { fetchUp = fn; }
export function __resetTokenCacheForTest(): void { tokenCache.clear(); }

/** 从 Copilot token 里的 proxy-ep 推导 API base URL；没有则回退默认值。 */
export function extractBaseUrlFromToken(token: string): string {
  for (const part of String(token ?? "").split(";")) {
    const p = part.trim();
    if (!p.startsWith("proxy-ep=")) continue;
    const ep = p.slice("proxy-ep=".length).trim();
    if (!ep) continue;
    if (ep.startsWith("proxy.")) return `https://api.${ep.slice("proxy.".length)}`;
    if (ep.startsWith("api.")) return `https://${ep}`;
    return `https://${ep}`;
  }
  return DEFAULT_BASE_URL;
}

/** expires_at 可能是秒或毫秒 */
export function normalizeExpiresAt(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1e10 ? n : n * 1000;
}

/** 看起来像 Copilot 短期 token（而不是 GitHub OAuth token）时直接复用 */
export function isCopilotToken(token: string): boolean {
  const t = String(token ?? "").trim();
  return t.startsWith("tid=") || t.includes("proxy-ep=");
}

function requestHeaders(copilotToken: string): Record<string, string> {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${copilotToken}`,
    "user-agent": COPILOT_USER_AGENT,
    "editor-version": EDITOR_VERSION,
    "editor-plugin-version": EDITOR_PLUGIN_VERSION,
    "copilot-integration-id": "vscode-chat",
    "openai-intent": "conversation-agent",
    "x-github-api-version": COPILOT_API_VERSION,
    "x-request-id": `req_${randomBytes(16).toString("hex")}`,
  };
}

function jsonErrorResult(status: number, message: string, transport = false): ChatResult {
  const payload = JSON.stringify({ error: { message, type: "copilot_error" } });
  return {
    status,
    body: new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode(payload));
        ctrl.close();
      },
    }),
    headers: { "content-type": "application/json" },
    errorText: message,
    transport,
  };
}

async function getCopilotToken(
  instance: InstanceConfig,
  githubToken: string,
): Promise<{ ok: true; token: string; baseUrl: string } | { ok: false; status: number; text: string; transport?: boolean }> {
  const cached = tokenCache.get(githubToken);
  if (cached && cached.expiresAt - Date.now() > REFRESH_MARGIN_MS) {
    return { ok: true, token: cached.token, baseUrl: cached.baseUrl };
  }
  try {
    const resp = await fetchUp(COPILOT_TOKEN_URL, {
      method: "GET",
      headers: {
        authorization: `Bearer ${githubToken}`,
        "user-agent": COPILOT_USER_AGENT,
        accept: "application/json",
        "editor-version": EDITOR_VERSION,
        "editor-plugin-version": EDITOR_PLUGIN_VERSION,
      },
    }, instance.proxy || "", { noProxy: instance.noProxy, ipFamily: instance.ipFamily });
    const text = await resp.text();
    if (!resp.ok) {
      return { ok: false, status: resp.status, text: text.slice(0, 300) || `copilot token exchange HTTP ${resp.status}` };
    }
    let data: any = {};
    try { data = JSON.parse(text); } catch { /* 保持空 */ }
    const token = String(data?.token ?? "");
    if (!token) return { ok: false, status: 502, text: "copilot token 响应缺少 token" };
    let expiresAt = normalizeExpiresAt(data?.expires_at);
    if (!expiresAt && Number.isFinite(Number(data?.refresh_in))) {
      expiresAt = Date.now() + Number(data.refresh_in) * 1000;
    }
    if (!expiresAt) expiresAt = Date.now() + 30 * 60 * 1000;
    const derived = extractBaseUrlFromToken(token);
    const endpointApi = typeof data?.endpoints?.api === "string" ? data.endpoints.api.replace(/\/$/, "") : "";
    const baseUrl = derived !== DEFAULT_BASE_URL ? derived : (endpointApi || DEFAULT_BASE_URL);
    tokenCache.set(githubToken, { token, baseUrl, expiresAt });
    if (tokenCache.size > 64) {
      // 简单上限：清掉最早的
      const first = tokenCache.keys().next().value;
      if (first !== undefined) tokenCache.delete(first);
    }
    return { ok: true, token, baseUrl };
  } catch (e) {
    return { ok: false, status: 502, text: `copilot token exchange failed: ${String(e).slice(0, 200)}`, transport: true };
  }
}

abstract class CopilotBase {
  readonly type = "copilot";
  protected base: string;
  protected modelsList: string[];

  constructor(protected cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? "").replace(/\/$/, "");
    this.modelsList = cfg.models && cfg.models.length ? cfg.models : DEFAULT_MODELS;
  }

  models(): string[] { return this.modelsList; }

  abstract chat(model: string, body: Record<string, any>, headers: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult>;

  protected async post(instance: InstanceConfig, path: string, body: Record<string, unknown>, model: string): Promise<ChatResult> {
    const token = instance.apiKey || "";
    if (!token) return jsonErrorResult(401, "copilot 实例缺少 GitHub OAuth Token（先在面板点浏览器登录）");
    const t0 = Date.now();
    let resolved: { token: string; baseUrl: string };
    if (isCopilotToken(token)) {
      resolved = { token, baseUrl: this.base || DEFAULT_BASE_URL };
    } else {
      const r = await getCopilotToken(instance, token);
      if (!r.ok) {
        const ms = Date.now() - t0;
        record(r.status, instance.template, r.text.slice(0, 120), instance.id);
        log(instance.id, model, "token-error", r.status, `${(ms / 1000).toFixed(2)}s`, r.text.slice(0, 120));
        return jsonErrorResult(r.status, r.text, r.transport);
      }
      resolved = { token: r.token, baseUrl: r.baseUrl };
    }
    const baseUrl = this.base || resolved.baseUrl;
    try {
      const resp = await fetchUp(`${baseUrl}${path}`, {
        method: "POST",
        headers: requestHeaders(resolved.token),
        body: JSON.stringify({ ...body, model }),
      }, instance.proxy || "", { noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      const ms = Date.now() - t0;
      const h: Record<string, string> = upstreamHeaders(resp);
      record(resp.status, instance.template, undefined, instance.id);
      log(instance.id, model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`);
      return { status: resp.status, body: resp.body, headers: h };
    } catch (e) {
      const ms = Date.now() - t0;
      const err = String(e).slice(0, 300);
      record(502, instance.template, err, instance.id);
      log(instance.id, model, "fetch-error", `${(ms / 1000).toFixed(2)}s`, err);
      return { status: 502, body: null, errorText: err, transport: true };
    }
  }
}

/** Copilot 模板 —— GitHub Copilot → OpenAI Chat Completions（/embeddings 也走同一套认证/头） */
export class CopilotTemplate extends CopilotBase {
  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    return this.post(instance, "/chat/completions", body, model);
  }

  async embed(model: string, body: Record<string, unknown>, instance: InstanceConfig): Promise<ChatResult> {
    return this.post(instance, "/embeddings", { ...body, model }, model);
  }
}

export const __test__ = {
  __setFetch,
  __resetTokenCacheForTest,
  extractBaseUrlFromToken,
  normalizeExpiresAt,
  isCopilotToken,
  requestHeaders,
  tokenCache,
  DEFAULT_BASE_URL,
};
