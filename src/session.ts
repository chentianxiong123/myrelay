/**
 * Session 铸造与复用。照 9router 两处源码移植：
 *   - open-sse/utils/sessionManager.js      → 4 级身份解析
 *   - open-sse/executors/opencode-zen.js     → ses_ 确定性派生
 *
 * ─────────────────────────────────────────────────────────────────────────
 * 关键认知（之前实现错在这）：
 *
 *   身份决定 KEY，translateSessionId 从 KEY **确定性派生** VALUE。
 *
 *   同一个身份 → 永远同一个 ses_ id。所以**不需要 Map 缓存**，进程重启也不丢，
 *   不存在逐出竞态。之前那版"随机铸造 + Map 缓存"是多余的。
 * ─────────────────────────────────────────────────────────────────────────
 */

import { createHash, randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// OpenCode ses_ 形状相关常量
// ---------------------------------------------------------------------------

export const OPENCODE_SESSION_RE = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/;
const BASE62_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SESSION_HEADER = "x-opencode-session";
const MAX_SESSION_LENGTH = 256;
/** Session prefix = 12 hex of ~(timeMs * 0x1000 + counter), low 48 bits, like the CLI. */
const SESSION_PREFIX_MASK = (1n << 48n) - 1n;
/** translateSessionId 用的时间域掩码（36 bit）。 */
const SESSION_TIME_MASK = (1n << 36n) - 1n;

/**
 * 上游会解码这个前缀并拒绝 counter 过大的 session（实测 0–16 过，>=100 失败），
 * 所以 counter 必须保持"真实"。
 */
function descendingTimeHex(time: bigint, counterValue: number): string {
  return (~(time * 0x1000n + BigInt(counterValue)) & SESSION_PREFIX_MASK)
    .toString(16)
    .padStart(12, "0");
}

function unstableRandom(n = 14): string {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += BASE62_CHARS[b % 62];
  return out;
}

/** 随机铸造（等价 9router `generateSessionId`）。仅在完全无身份时兜底。 */
export function mintSession(nowMs: number = Date.now()): string {
  return `ses_${descendingTimeHex(BigInt(nowMs), 1)}${unstableRandom()}`;
}

/**
 * 把任意身份串**确定性**转成 OpenCode ses_ id。忠实照抄 9router `opencode-zen.js:69`。
 *
 * ⚠️⚠️ 不要用这个走 `/inference/v1` 免费层。实测连发 3 次全 429。⚠️⚠️
 *
 * 原因：SESSION_TIME_MASK 只有 36 bit，而 `nowMs * 0x1000` 需要 ~51 bit。
 * 截断高 15 位后，前缀高位形态与真 CLI 完全不同，上游解码即拒。
 *   真实时间戳版前缀：dd83e3e33ffe（顶 nibble 0xd）
 *   digest 派生版前缀：5bfb9fa59ffe（顶 nibble 0x5）
 *
 * 9router 的 zen 执行器跑的是 `RESPONSES_BASE_URL = /zen/v1/responses`，
 * 不是 `/inference/v1`，所以它在 9router 那边没事。别脱离端点抄函数。
 *
 * 保留在此仅作 9router 行为的忠实记录。zen 路径用 `mintSession()` 铸造。
 */
export function translateSessionId(sessionId: string, clientTool = ""): string {
  const trimmed = typeof sessionId === "string" ? sessionId.trim() : "";
  if (OPENCODE_SESSION_RE.test(trimmed)) return trimmed;

  const digest = createHash("sha256")
    .update(`opencode\0${clientTool || "generic"}\0${sessionId || ""}`)
    .digest();

  const time = BigInt(`0x${digest.subarray(0, 5).toString("hex")}`) & SESSION_TIME_MASK;
  const timeHex = descendingTimeHex(time, 1);
  let randomPart = "";
  for (let i = 6; i < 20; i++) randomPart += BASE62_CHARS[digest[i] % 62];
  return `ses_${timeHex}${randomPart}`;
}

/** 客户端 header 里自带合法 ses_ → 直接沿用（最高优先，保留原始身份）。 */
export function nativeSession(headers?: Record<string, string>): string | null {
  if (!headers || typeof headers !== "object") return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === SESSION_HEADER) {
      const normalized = normalizeSession(value);
      if (normalized && OPENCODE_SESSION_RE.test(normalized)) return normalized;
    }
  }
  return null;
}

function normalizeSession(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > MAX_SESSION_LENGTH) return null;
  return normalized;
}

// ---------------------------------------------------------------------------
// TTL：照 9router runtimeConfig —— 2 小时，清理周期 30 分钟
// ---------------------------------------------------------------------------

export const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
export const SESSION_CLEANUP_INTERVAL_MS = 30 * 60 * 1000;

function sha16(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

// ---------------------------------------------------------------------------
// 1) 客户端自带 session（最高优先级：保留下游身份）
// ---------------------------------------------------------------------------

const SESSION_ID_HEADER_KEYS = ["x-session-id", "session-id", "session_id", "x-amp-thread-id"];
const CLAUDE_CODE_SESSION_RE = /_session_([a-f0-9-]+)$/;
const CLAUDE_CODE_SESSION_HEADER = "x-claude-code-session-id";
const ANTIGRAVITY_CONV_RE = /^[a-z]+\/([0-9a-f-]{36})\//i;

function headerValue(headers: Record<string, string> | undefined, key: string): string | null {
  if (!headers || typeof headers !== "object") return null;
  return normalizeSession(headers[key] ?? headers[key.toLowerCase()]);
}

function extractClaudeCodeSession(userId: unknown): string | null {
  if (typeof userId !== "string" || !userId) return null;
  const m = userId.match(CLAUDE_CODE_SESSION_RE);
  if (m) return m[1];
  if (userId[0] === "{") {
    try {
      return normalizeSession((JSON.parse(userId) as any)?.session_id);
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
  const antigravity = sid != null && sid !== "" ? normalizeSession(String(sid)) : null;
  if (antigravity) return `antigravity:${antigravity}`;
  const reqId = typeof (body as any)?.requestId === "string" ? (body as any).requestId : null;
  const agMatch = typeof reqId === "string" ? reqId.match(ANTIGRAVITY_CONV_RE) : null;
  if (agMatch) return `antigravity:${agMatch[1]}`;

  for (const key of SESSION_ID_HEADER_KEYS) {
    const v = headerValue(headers, key);
    if (v) return v;
  }

  const requestId = scope === "kiro" ? null : headerValue(headers, "x-client-request-id");
  if (requestId) return requestId;

  return (
    normalizeSessionIdSafe((body as any)?.prompt_cache_key) ??
    normalizeSessionIdSafe((body as any)?.session_id) ??
    normalizeSessionIdSafe((body as any)?.conversation_id) ??
    (scope === "kiro" ? null : normalizeSessionIdSafe((body as any)?.metadata?.user_id)) ??
    null
  );
}

function normalizeSessionIdSafe(v: unknown): string | null {
  return normalizeSession(v);
}

/** body 里是否带任何 session 提示（决定是否走 manager 解析）。 */
export function bodyHasSessionHints(body: Record<string, any> | undefined): boolean {
  try {
    if (!body || typeof body !== "object") return false;
    if (typeof body.session_id === "string" && body.session_id.trim()) return true;
    if (typeof body.conversation_id === "string" && body.conversation_id.trim()) return true;
    if (typeof body.prompt_cache_key === "string" && body.prompt_cache_key.trim()) return true;
    if (body.metadata && typeof body.metadata.user_id === "string" && body.metadata.user_id.trim())
      return true;
    if (body.request && body.request.sessionId != null && String(body.request.sessionId) !== "")
      return true;
    return false;
  } catch {
    return false;
  }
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

function generateBinaryStyleId(): string {
  return `${randomUUID()}${Date.now().toString()}`;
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

// ---------------------------------------------------------------------------
// 2.5) 首条 user 消息（补 9router 优先级里的一个洞）
// ---------------------------------------------------------------------------

/**
 * 9router 故意不做这一级：怕两个会话首条都是 "hi" 撞车。
 *
 * 但那是"宁撞车不区分"的取舍 —— 在按 session 计额度的免费层上，撞车 = 所有
 * 会话共享一个 session = 额度烧光。裸 OpenAI 兼容客户端两头都没有
 * （不发 client session，第一条又还没 assistant 文本），9router 那套会全落
 * 到 per-connection，实测 3 个不同会话拿到同一个 ses_。
 *
 * 这里补上：仅当 assistant 文本不足 50 字符时才用它，一旦 assistant 累积够长，
 * 级别 2 接管并稳定。MIN_LEN 挡掉超短 prompt 的碰撞。
 */
const USER_MIN_LEN = 16;
const USER_CAP_LEN = 128;
const firstUserStore = new Map<string, CachedEntry>();

function firstUserText(body: Record<string, any>): string {
  for (const item of requestMessages(body)) {
    if (item?.role !== "user") continue;
    if (typeof item.content === "string") return item.content;
    if (Array.isArray(item.content)) {
      let t = "";
      for (const c of item.content) t += c?.text || "";
      if (t) return t;
    }
  }
  return "";
}

function firstUserSessionId(scope: string, body: Record<string, any>, ttlMs: number): string | null {
  const text = firstUserText(body);
  if (text.length < USER_MIN_LEN) return null;
  const hash = sha16(`${scope}:u:${text.slice(0, USER_CAP_LEN)}`);
  const existing = firstUserStore.get(hash);
  if (existing && Date.now() - existing.lastUsed < ttlMs) {
    existing.lastUsed = Date.now();
    return existing.sessionId;
  }
  evictIfFull(firstUserStore);
  const sessionId = generateBinaryStyleId();
  firstUserStore.set(hash, { sessionId, lastUsed: Date.now() });
  return sessionId;
}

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
// 4 级优先级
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
  source: "client" | "assistant" | "user" | "workspace" | "connection" | "ephemeral";
}

export function resolveSessionIdentity(opts: SessionIdentityOpts = {}): SessionIdentity {
  const { headers, body = {}, connectionId, workspaceId, scope = "", ttlMs = SESSION_TTL_MS } = opts;

  const client = extractClientSessionId(headers, body, scope);
  if (client) return { sessionId: client, ephemeral: false, source: "client" };

  const fromAssistant =
    scope === "kiro" ? null : assistantTextSessionId(`${scope}:${connectionId || ""}`, body, ttlMs);
  if (fromAssistant) return { sessionId: fromAssistant, ephemeral: false, source: "assistant" };

  const fromUser = firstUserSessionId(`${scope}:${connectionId || ""}`, body, ttlMs);
  if (fromUser) return { sessionId: fromUser, ephemeral: false, source: "user" };

  const ws = normalizeSession(workspaceId);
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
  const ttlMs = opts.ttlMs ?? SESSION_TTL_MS;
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

/** 清理过期条目。 */
export function cleanupExpiredStores(ttlMs: number = SESSION_TTL_MS): void {
  const now = Date.now();
  for (const map of [runtimeSessionStore, assistantSessionStore, firstUserStore, continuationStore]) {
    for (const [key, entry] of map) {
      if (now - entry.lastUsed > ttlMs) map.delete(key);
    }
  }
}

export function clearSessionStores(): void {
  runtimeSessionStore.clear();
  assistantSessionStore.clear();
  firstUserStore.clear();
  continuationStore.clear();
}

// ---------------------------------------------------------------------------
// zen 完整链路：native header → 身份解析 → 确定性派生
// 照 opencode-zen.js prepareRequestCredentials 的取舍顺序。
// ---------------------------------------------------------------------------

export interface ZenSessionOpts {
  headers?: Record<string, string>;
  body?: Record<string, any>;
  connectionId?: string;
  /** 下游客户端名（claude-code / codex ...），进 SHA-256 的盐 */
  clientTool?: string;
  scope?: string;
}

export interface ZenSessionResult {
  sessionId: string;
  /** native = 客户端自带合法 ses_；derived = 从身份派生 */
  via: "native" | "derived";
  source: SessionIdentity["source"];
}

/**
 * zen 用的最终 session id。
 *
 * 顺序：nativeSession(headers) ‖ translateSessionId(resolveSessionId(...), clientTool)
 */
export function zenSessionId(opts: ZenSessionOpts = {}): ZenSessionResult {
  const native = nativeSession(opts.headers);
  if (native) return { sessionId: native, via: "native", source: "client" };

  const identity = resolveSessionIdentity({
    headers: opts.headers,
    body: opts.body,
    // 守卫：无连接身份时落到稳定常量，绝不 undefined —— 否则 deriveSessionId 退化成随机
    connectionId: opts.connectionId ?? "zen:default",
    scope: opts.scope ?? "opencode-zen",
  });
  return {
    sessionId: translateSessionId(identity.sessionId, opts.clientTool ?? ""),
    via: "derived",
    source: identity.source,
  };
}