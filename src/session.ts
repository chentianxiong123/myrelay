/**
 * Session 铸造与复用。照 9router `open-sse/utils/sessionManager.js` 移植。
 *
 * 两套东西：
 *   1. zen session —— 必须是 OpenCode 的 `ses_` 形状（倒序时间戳 + base62），上游按它计额度
 *   2. 会话身份解析 —— 4 级优先级决定"这个请求属于哪个会话"，决定复用哪个 session
 *
 * 身份决定 key，铸造产生 value。两者分离。
 */

import { createHash, randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// 通用二进制风格 id（randomUUID + Date.now()，同 9router generateBinaryStyleId）
// ---------------------------------------------------------------------------

function generateBinaryStyleId(): string {
  return `${randomUUID()}${Date.now().toString()}`;
}

// ---------------------------------------------------------------------------
// zen session 铸造：ses_ + 倒序时间戳(48bit) + 14 位 base62
// ---------------------------------------------------------------------------

const MASK48 = (1n << 48n) - 1n;
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export function mintSession(nowMs: number = Date.now()): string {
  const v = (~(BigInt(nowMs) * 0x1000n + 1n) & MASK48).toString(16).padStart(12, "0");
  const bytes = new Uint8Array(14);
  crypto.getRandomValues(bytes);
  let rand = "";
  for (const b of bytes) rand += BASE62[b % 62];
  return `ses_${v}${rand}`;
}

function sha16(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function normalizeSessionId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return v && v.length <= 256 ? v : null;
}

// ---------------------------------------------------------------------------
// 1) 客户端自带 session（最高优先级：保留下游身份）
// ---------------------------------------------------------------------------

const SESSION_HEADER_KEYS = ["x-session-id", "session-id", "session_id", "x-amp-thread-id"];
const CLAUDE_CODE_SESSION_RE = /_session_([a-f0-9-]+)$/;
const CLAUDE_CODE_SESSION_HEADER = "x-claude-code-session-id";
const ANTIGRAVITY_CONV_RE = /^[a-z]+\/([0-9a-f-]{36})\//i;

function headerValue(headers: Record<string, string> | undefined, key: string): string | null {
  if (!headers || typeof headers !== "object") return null;
  return normalizeSessionId(headers[key] ?? headers[key.toLowerCase()]);
}

function extractClaudeCodeSession(userId: unknown): string | null {
  if (typeof userId !== "string" || !userId) return null;
  const m = userId.match(CLAUDE_CODE_SESSION_RE);
  if (m) return m[1];
  if (userId[0] === "{") {
    try {
      return normalizeSessionId((JSON.parse(userId) as any)?.session_id);
    } catch {
      /* noop */
    }
  }
  return null;
}

function extractClientSessionId(
  headers: Record<string, string> | undefined,
  body: Record<string, any>,
  scope = "",
): string | null {
  const claude =
    extractClaudeCodeSession((body as any)?.metadata?.user_id) ??
    headerValue(headers, CLAUDE_CODE_SESSION_HEADER);
  if (claude) return `claude:${claude}`;

  const sid = (body as any)?.request?.sessionId;
  const antigravity = sid != null && sid !== "" ? normalizeSessionId(String(sid)) : null;
  if (antigravity) return `antigravity:${antigravity}`;
  const reqId = typeof (body as any)?.requestId === "string" ? (body as any).requestId : null;
  const agMatch = typeof reqId === "string" ? reqId.match(ANTIGRAVITY_CONV_RE) : null;
  if (agMatch) return `antigravity:${agMatch[1]}`;

  for (const key of SESSION_HEADER_KEYS) {
    const v = headerValue(headers, key);
    if (v) return v;
  }

  const requestId = scope === "kiro" ? null : headerValue(headers, "x-client-request-id");
  if (requestId) return requestId;

  return (
    normalizeSessionId((body as any)?.prompt_cache_key) ??
    normalizeSessionId((body as any)?.session_id) ??
    normalizeSessionId((body as any)?.conversation_id) ??
    (scope === "kiro" ? null : normalizeSessionId((body as any)?.metadata?.user_id)) ??
    null
  );
}

// ---------------------------------------------------------------------------
// 2) 累积 assistant 文本哈希（避免"首条 user prompt 相同"撞车）
// ---------------------------------------------------------------------------

const ASSISTANT_MIN_LEN = 50;
const ASSISTANT_CAP_LEN = 50;

interface CachedEntry {
  sessionId: string;
  lastUsed: number;
}

const assistantSessionStore = new Map<string, CachedEntry>();
const runtimeSessionStore = new Map<string, CachedEntry>();
const continuationStore = new Map<string, CachedEntry>();
const MAX_ENTRIES = 5000;

function requestMessages(body: Record<string, any>): any[] {
  if (Array.isArray(body?.messages)) return body.messages;
  if (Array.isArray(body?.input)) return body.input;
  return [];
}

function accumulateAssistantText(body: Record<string, any>): string {
  let text = "";
  for (const item of requestMessages(body)) {
    if (item?.role !== "assistant") continue;
    if (typeof item.content === "string") text += item.content;
    else if (Array.isArray(item.content)) {
      for (const c of item.content) text += c?.text || c?.output || "";
    }
    if (text.length >= ASSISTANT_CAP_LEN) break;
  }
  return text;
}

function evictIfFull(map: Map<string, CachedEntry>): void {
  if (map.size >= MAX_ENTRIES) map.delete(map.keys().next().value!);
}

function assistantTextSessionId(scope: string, body: Record<string, any>, ttlMs: number): string | null {
  const text = accumulateAssistantText(body);
  if (text.length < ASSISTANT_MIN_LEN) return null;
  const hash = sha16(`${scope}:${text.slice(0, ASSISTANT_CAP_LEN)}`);
  const existing = assistantSessionStore.get(hash);
  if (existing && Date.now() - existing.lastUsed < ttlMs) {
    existing.lastUsed = Date.now();
    return existing.sessionId;
  }
  evictIfFull(assistantSessionStore);
  const sessionId = generateBinaryStyleId();
  assistantSessionStore.set(hash, { sessionId, lastUsed: Date.now() });
  return sessionId;
}

/** 按连接稳定的 session（进程生命周期内不变，模拟二进制的"每次启动生成一次"）。 */
function deriveSessionId(connectionId: string | undefined, ttlMs: number): string {
  if (!connectionId) return generateBinaryStyleId();
  const existing = runtimeSessionStore.get(connectionId);
  if (existing && Date.now() - existing.lastUsed < ttlMs) {
    existing.lastUsed = Date.now();
    return existing.sessionId;
  }
  evictIfFull(runtimeSessionStore);
  const sessionId = generateBinaryStyleId();
  runtimeSessionStore.set(connectionId, { sessionId, lastUsed: Date.now() });
  return sessionId;
}

// ---------------------------------------------------------------------------
// 4 级优先级：客户端 session → assistant 文本哈希 → workspaceId → 按连接
// ---------------------------------------------------------------------------

export interface SessionIdentityOpts {
  headers?: Record<string, string>;
  body?: Record<string, any>;
  connectionId?: string;
  workspaceId?: string;
  scope?: string;
  ttlMs?: number;
}

export interface SessionIdentity {
  sessionId: string;
  ephemeral: boolean;
  /** 命中的是哪一级（便于排查） */
  source: "client" | "assistant" | "workspace" | "connection" | "ephemeral";
}

export function resolveSessionIdentity(opts: SessionIdentityOpts = {}): SessionIdentity {
  const { headers, body = {}, connectionId, workspaceId, scope = "", ttlMs = 3600_000 } = opts;

  const client = extractClientSessionId(headers, body, scope);
  if (client) return { sessionId: client, ephemeral: false, source: "client" };

  const fromAssistant =
    scope === "kiro" ? null : assistantTextSessionId(`${scope}:${connectionId || ""}`, body, ttlMs);
  if (fromAssistant) return { sessionId: fromAssistant, ephemeral: false, source: "assistant" };

  const ws = normalizeSessionId(workspaceId);
  if (ws) return { sessionId: ws, ephemeral: false, source: "workspace" };

  if (scope === "kiro") return { sessionId: generateBinaryStyleId(), ephemeral: true, source: "ephemeral" };

  return { sessionId: deriveSessionId(connectionId, ttlMs), ephemeral: false, source: "connection" };
}

export function resolveSessionId(opts: SessionIdentityOpts = {}): string {
  return resolveSessionIdentity(opts).sessionId;
}

/** continuation id：per (scope, connection, session)，ephemeral 时每次新的。 */
export function resolveContinuationId(opts: {
  sessionId?: string;
  connectionId?: string;
  scope?: string;
  ephemeral?: boolean;
  ttlMs?: number;
} = {}): string {
  if (opts.ephemeral) return randomUUID();
  const ttlMs = opts.ttlMs ?? 3600_000;
  const key = `${opts.scope ?? ""}:${opts.connectionId ?? ""}:${opts.sessionId ?? ""}`;
  const existing = continuationStore.get(key);
  if (existing && Date.now() - existing.lastUsed < ttlMs) {
    const entry = { sessionId: existing.sessionId, lastUsed: Date.now() };
    continuationStore.delete(key);
    continuationStore.set(key, entry);
    return entry.sessionId;
  }
  evictIfFull(continuationStore);
  const continuationId = randomUUID();
  continuationStore.set(key, { sessionId: continuationId, lastUsed: Date.now() });
  return continuationId;
}

/** 清理过期条目（供调用方挂定时器）。 */
export function cleanupExpiredStores(ttlMs: number): void {
  const now = Date.now();
  for (const map of [runtimeSessionStore, assistantSessionStore, continuationStore]) {
    for (const [key, entry] of map) {
      if (now - entry.lastUsed > ttlMs) map.delete(key);
    }
  }
}

export function clearSessionStores(): void {
  runtimeSessionStore.clear();
  assistantSessionStore.clear();
  continuationStore.clear();
}