/**
 * freecode.sh 模板（对齐 ZFXing-lite/freecode2api-new）：
 *   - 上游只有 Anthropic Messages：POST https://api.freecode.sh/api/workspace/inference/v1/messages
 *   - 认证：OAuth 设备流 refresh token + P-256 DPoP（RFC 9449）+ 设备指纹头
 *   - 凭据：instance.apiKey 存桌面端 fcv3:<base64> 或明文 JSON
 *       {"refreshToken": "...", "dpopPrivateJwk": {...}, "deviceSalt"?: "...", "installId"?: "...", "accessToken"?: "...", "expiresAt"?: 0}
 *   - token 刷新/设备登记在进程内存缓存（不落盘）；每个实例独立设备盐/安装号
 */
import { createHash, createPrivateKey, randomUUID, sign as cryptoSign } from "node:crypto";
import os from "node:os";
import { readFileSync } from "node:fs";
import type { ChatResult, Template } from "../provider.ts";
import { upstreamHeaders } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import { providerLog } from "./log.ts";
import { toClaudeMessages, toClaudeTools, claudeToOpenAIStream } from "./anthropic.ts";

const log = providerLog("freecode");

export const DEFAULT_AUTH_ORIGIN = "https://auth.freecode.sh";
export const DEFAULT_API_ORIGIN = "https://api.freecode.sh";
export const DEFAULT_CLIENT_VERSION = "0.1.0-rc.2038";
const CLIENT_ID = "freecode-cli";
const CHANNEL_RC = "https://releases.freecode.sh/native/desktop/channels/rc.json";
const PATH_DEVICE_CODE = "/api/auth/device/code";
const PATH_TOKEN = "/api/auth/oauth2/token";
const PATH_SESSION = "/api/auth/get-session";
const PATH_CATALOG = "/api/workspace/funded-models";
const PATH_MESSAGES = "/api/workspace/inference/v1/messages";

let fetchUp: (url: string, init: RequestInit, proxy?: string, opts?: any) => Promise<Response> = fetchVia;
export function __setFetch(fn: typeof fetchUp): void { fetchUp = fn; }

interface JWK { kty?: string; crv?: string; x?: string; y?: string; d?: string }
interface Credential {
  refreshToken: string;
  jwk: JWK;
  deviceSalt: string;
  installID: string;
  accessToken?: string;
  expiresAt?: number;
  platform?: string;
  arch?: string;
  deviceLabel?: string;
  timezone?: string;
  version?: string;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");
const workspaceKey = (instanceId: string, cred: Credential) =>
  `${instanceId}\u0000${sha256hex(`${cred.refreshToken}\u0000${cred.jwk.d ?? ""}`).slice(0, 16)}`;

export function __resetCachesForTest(): void {
  tokens.clear(); registered.clear(); identities.clear(); installIDs.clear(); conversations.clear();
  versions.clear(); refreshOverrides.clear();
}

const tokens = new Map<string, { accessToken: string; refreshToken: string; expiresAt: number }>();
const refreshOverrides = new Map<string, string>();
const registered = new Set<string>();
const identities = new Map<string, Identity>();
const installIDs = new Map<string, string>();
const conversations = new Map<string, { id: string; createdAt: number }>();
const versions = new Map<string, string>();
const refreshLocks = new Map<string, Promise<string>>();

/** ---------- 凭据解析（fcv3 / 明文 JSON） ---------- */
function jwkOf(m: any): JWK | null {
  if (!m || typeof m !== "object") return null;
  const g = (k: string) => (typeof m[k] === "string" ? m[k] : "");
  const j = { kty: g("kty"), crv: g("crv"), x: g("x"), y: g("y"), d: g("d") };
  if (j.kty !== "EC" || j.crv !== "P-256") return null;
  for (const f of [j.x, j.y, j.d]) {
    if (f.length < 40 || f.length > 90 || /[+/=\n ]/.test(f)) return null;
  }
  return j;
}

function decodeFcv3(b64: string): any | null {
  try {
    const raw = Buffer.from(b64.trim(), "base64").toString("utf8") || Buffer.from(b64.trim(), "base64url").toString("utf8");
    return JSON.parse(raw);
  } catch { return null; }
}

function findFcv3(v: any): any | null {
  if (typeof v === "string") {
    const s = v.trim();
    if (s.startsWith("fcv3:")) return decodeFcv3(s.slice(5));
    return null;
  }
  if (Array.isArray(v)) { for (const x of v) { const r = findFcv3(x); if (r) return r; } }
  else if (v && typeof v === "object") { for (const x of Object.values(v)) { const r = findFcv3(x); if (r) return r; } }
  return null;
}

export function parseFreecodeCredential(raw: string, instance: InstanceConfig): Credential | null {
  let s = String(raw ?? "").trim().replace(/^["']|["']$/g, "");
  if (!s) return null;
  let obj: any = null;
  if (s.startsWith("fcv3:")) obj = decodeFcv3(s.slice(5));
  else {
    try {
      obj = JSON.parse(s);
    } catch { return null; }
  }
  if (!obj || typeof obj !== "object") return null;
  const inner = findFcv3(obj);
  if (inner && typeof inner === "object") obj = inner;
  const get = (o: any, ...keys: string[]) => { for (const k of keys) if (typeof o?.[k] === "string" && o[k]) return o[k]; return ""; };
  const refreshToken = get(obj, "refreshToken", "refresh_token");
  const jwk = (() => {
    for (const k of ["dpopPrivateJwk", "dpopJwk", "jwk"]) { const j = jwkOf(obj[k]); if (j) return j; }
    return null;
  })();
  if (!refreshToken || !jwk) return null;
  const instAny = instance as any;
  const deviceSalt = get(obj, "deviceSalt", "device_salt") || String(instAny.deviceSalt ?? instAny.device_salt ?? "");
  const rawInstall = get(obj, "installId", "install_id", "installationId") || String(instAny.installId ?? instAny.install_id ?? "");
  const accountKey = `${instance.id}\u0000${sha256hex(refreshToken + "\u0000" + jwk.d)}`;
  const installID = rawInstall || installIDs.get(accountKey) || (() => {
    const v = "h1_" + sha256hex("freecode:installation:v1\u0000" + accountKey);
    installIDs.set(accountKey, v);
    return v;
  })();
  return {
    refreshToken,
    jwk,
    deviceSalt,
    installID,
    accessToken: get(obj, "accessToken", "access_token") || undefined,
    expiresAt: Number(obj.expiresAt ?? obj.expires_at) || undefined,
    platform: get(obj, "platform") || undefined,
    arch: get(obj, "arch", "architecture") || undefined,
    deviceLabel: get(obj, "deviceLabel", "device_label") || undefined,
    timezone: get(obj, "timezone") || undefined,
    version: get(obj, "version", "clientVersion", "client_version") || undefined,
  };
}

/** ---------- DPoP（ES256，RFC 9449） ---------- */
export function dpopProof(jwk: JWK, method: string, url: string, accessToken?: string, now = Date.now()): string {
  const header = { typ: "dpop+jwt", alg: "ES256", jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } };
  const payload: Record<string, any> = { htm: method.toUpperCase(), htu: url, iat: Math.floor(now / 1000), jti: randomUUID() };
  if (accessToken) payload.ath = b64u(createHash("sha256").update(accessToken).digest());
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const key = createPrivateKey({ key: jwk as any, format: "jwk" } as any);
  const sig = cryptoSign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" } as any);
  return `${input}.${b64u(sig)}`;
}

/** ---------- 机器指纹（六段）+ 账号盐派生 ---------- */
interface Snapshot {
  cpu: { model: string; cores: number; arch: string; platform: string };
  machineId: string;
  network: { macAddresses: string[] };
  os: { hostname: string; platform: string; release: string; arch: string };
  runtime: { nodeVersion: string; shell: string; timezone: string; locale: string };
  system: { uuid: string; manufacturer: string; model: string };
}
export interface Identity { version: number; fingerprint: string; quality: string; components: Record<string, string> }

function readFirst(paths: string[]): string {
  for (const p of paths) { try { const v = readFileSync(p, "utf8").trim(); if (v) return v; } catch { /* 文件不存在或不可读，继续找下一个 */ } }
  return "";
}
function nodePlatform(): string { return process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux"; }
function nodeArch(): string { return process.arch === "x64" ? "x64" : process.arch === "arm64" ? "arm64" : process.arch === "ia32" ? "ia32" : process.arch; }
function readCpuModel(): string {
  try {
    const t = readFileSync("/proc/cpuinfo", "utf8");
    for (const line of t.split("\n")) if (line.startsWith("model name") || line.startsWith("Model")) { const i = line.indexOf(":"); if (i > 0) return line.slice(i + 1).trim(); }
  } catch { /* 无 /proc/cpuinfo 或非 Linux，返回空 CPU 型号 */ }
  return "";
}
function readMacs(): string[] {
  const out: string[] = [];
  const ifs = os.networkInterfaces();
  for (const list of Object.values(ifs)) for (const x of list ?? []) {
    if (!x.mac || x.mac === "00:00:00:00:00:00" || x.internal) continue;
    out.push(x.mac.toLowerCase());
  }
  return [...new Set(out)].sort().slice(0, 8);
}
const GENERIC_UUIDS = new Set([
  "03000200040005000006000700080009", "00020003000400050006000700080009", "123456781234567890abcddeefaabbcc",
]);
export function collectSnapshot(): Snapshot {
  const platform = nodePlatform(), arch = nodeArch();
  const rawUuid = readFirst(["/sys/class/dmi/id/product_uuid"]).toLowerCase().replace(/-/g, "");
  const uuid = GENERIC_UUIDS.has(rawUuid) ? "" : rawUuid;
  let release = "";
  try {
    const t = readFileSync("/etc/os-release", "utf8");
    for (const line of t.split("\n")) if (line.startsWith("VERSION_ID=")) release = line.split("=").slice(1).join("=").trim().replace(/^"|"$/g, "");
  } catch { /* 无 /etc/os-release，回退 os.release() */ }
  if (!release) release = os.release().split("\n")[0] ?? "";
  let timezone = "UTC", locale = "en-US";
  try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { /* Intl 不可用，保持 UTC */ }
  try { locale = Intl.DateTimeFormat().resolvedOptions().locale || "en-US"; } catch { /* Intl 不可用，保持 en-US */ }
  return {
    cpu: { model: readCpuModel(), cores: os.cpus().length, arch, platform },
    machineId: readFirst(["/etc/machine-id", "/var/lib/dbus/machine-id"]),
    network: { macAddresses: readMacs() },
    os: { hostname: os.hostname(), platform, release, arch },
    runtime: { nodeVersion: "v22.20.0", shell: platform === "win32" ? "powershell" : "bash", timezone, locale },
    system: {
      uuid,
      manufacturer: readFirst(["/sys/class/dmi/id/sys_vendor"]),
      model: readFirst(["/sys/class/dmi/id/product_name"]),
    },
  };
}
const SALT_POOLS = {
  cpu: ["Intel(R) Core(TM) i7-12700H CPU @ 2.30GHz", "Intel(R) Core(TM) i5-1135G7 @ 2.40GHz", "AMD Ryzen 7 5800X 8-Core Processor", "Apple M2"],
  model: ["XPS 15 9520", "ThinkPad X1 Carbon Gen 10", "Latitude 5430", "MacBookPro18,3"],
  vendor: ["Dell Inc.", "LENOVO", "ASUSTeK COMPUTER INC.", "Apple Inc."],
  locale: ["en-US", "zh-CN", "en-GB", "ja-JP", "de-DE", "zh-TW"],
  tz: ["Asia/Shanghai", "Asia/Tokyo", "America/New_York", "America/Los_Angeles", "Europe/London", "Asia/Singapore"],
};
function pick(pool: string[], salt: string, kind: string): string {
  const h = createHash("sha256").update(`freecode:derive:${kind}\u0000${salt}`).digest();
  return pool[((h[0]! << 8) | h[1]!) % pool.length]!;
}
function deriveUUID(salt: string, kind: string, base: string): string {
  const b = createHash("sha256").update(`freecode:device-salt:v1\u0000${kind}\u0000${salt}\u0000${base}`).digest().subarray(0, 16);
  b[6] = ((b[6]! & 0x0f) | 0x40); b[8] = ((b[8]! & 0x3f) | 0x80);
  const h = Buffer.from(b).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function deriveMAC(salt: string, index: number): string {
  const b = createHash("sha256").update(`freecode:derive:mac\u0000${salt}\u0000${index}`).digest();
  const a = [b[0]!, b[1]!, b[2]!, b[3]!, b[4]!, b[5]!];
  a[0] = (a[0]! | 0x02) & ~0x01;
  return a.map(x => x.toString(16).padStart(2, "0")).join(":");
}
function shiftRelease(release: string, salt: string): string {
  const parts = release.split("."); if (parts.length < 2) return release;
  const n = Number(parts[parts.length - 1]); if (!Number.isFinite(n)) return release;
  const h = createHash("sha256").update(`freecode:derive:release\u0000${salt}`).digest();
  parts[parts.length - 1] = String(n + (h[0]! % 3));
  return parts.join(".");
}
export function deriveSnapshot(s: Snapshot, salt: string): Snapshot {
  if (!salt) return s;
  const c = JSON.parse(JSON.stringify(s)) as Snapshot;
  if (c.machineId) c.machineId = deriveUUID(salt, "machine", c.machineId);
  if (c.system.uuid) c.system.uuid = deriveUUID(salt, "uuid", c.system.uuid);
  else if (!c.machineId) c.system.uuid = deriveUUID(salt, "synthetic", "fallback");
  if (c.cpu.model) c.cpu.model = pick(SALT_POOLS.cpu, salt, "cpu");
  if (c.system.model) c.system.model = pick(SALT_POOLS.model, salt, "model");
  if (c.system.manufacturer) c.system.manufacturer = pick(SALT_POOLS.vendor, salt, "vendor");
  if (c.network.macAddresses.length) c.network.macAddresses = c.network.macAddresses.map((_, i) => deriveMAC(salt, i));
  if (c.os.hostname) c.os.hostname = c.os.hostname + "-" + createHash("sha256").update(`freecode:device-salt-host:v1\u0000${salt}`).digest("hex").slice(0, 6);
  if (c.os.release) c.os.release = shiftRelease(c.os.release, salt);
  if (c.runtime.locale) c.runtime.locale = pick(SALT_POOLS.locale, salt, "locale");
  if (c.runtime.timezone) c.runtime.timezone = pick(SALT_POOLS.tz, salt, "tz");
  return c;
}
export function computeIdentity(s: Snapshot): Identity {
  const hashed = (v: any) => sha256hex(JSON.stringify(v));
  const components: Record<string, string> = {
    cpu: hashed(s.cpu), machine: hashed(s.machineId), network: hashed(s.network),
    os: hashed(s.os), runtime: hashed(s.runtime), system: hashed(s.system),
  };
  const keys = ["cpu", "machine", "network", "os", "runtime", "system"];
  const body = "{" + keys.map(k => `${JSON.stringify(k)}:${JSON.stringify(components[k])}`).join(",") + "}";
  const fp = b64u(createHash("sha256").update("freecode:machine-fingerprint:v1\u0000" + body).digest());
  const quality = s.machineId || s.system.uuid ? "strong" : "weak";
  return { version: 1, fingerprint: fp, quality, components };
}
export function identityHeader(identity: Identity): string {
  return b64u(JSON.stringify({ v: identity.version, f: identity.fingerprint, q: identity.quality, c: identity.components }));
}
function identityFor(cred: Credential): Identity {
  const key = `${cred.deviceSalt}\u0000${cred.installID}`;
  const hit = identities.get(key); if (hit) return hit;
  const snap = deriveSnapshot(collectSnapshot(), cred.deviceSalt);
  const id = computeIdentity(snap); identities.set(key, id); return id;
}

/** ---------- 请求上下文 ---------- */
interface Ctx { cred: Credential; accountKey: string; inst: InstanceConfig; authOrigin: string; apiOrigin: string; }
function clientHeaders(ctx: Ctx, cred: Credential): Record<string, string> {
  const version = versions.get(ctx.accountKey) || cred.version || DEFAULT_CLIENT_VERSION;
  const platform = cred.platform || nodePlatform();
  const arch = cred.arch || nodeArch();
  const label = cred.deviceLabel || (platform === "win32" ? "Free Code on Windows" : platform === "darwin" ? "Free Code on macOS" : "Free Code on Linux");
  const tz = cred.timezone || (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
  return {
    "user-agent": `FreeCode/${version}`,
    "x-freecode-version": version,
    accept: "application/json",
    "x-freecode-platform": platform,
    "x-freecode-architecture": arch,
    "x-freecode-device-label": label,
    "x-freecode-timezone": tz,
    "x-freecode-installation": cred.installID,
    "x-freecode-machine-identity": identityHeader(identityFor(cred)),
  };
}

async function refreshAccessToken(ctx: Ctx): Promise<string> {
  const key = ctx.accountKey;
  const lock = refreshLocks.get(key);
  if (lock) return lock;
  const p = (async () => {
    const url = ctx.authOrigin + PATH_TOKEN;
    const proof = dpopProof(ctx.cred.jwk, "POST", url, "", Date.now());
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshOverrides.get(key) || ctx.cred.refreshToken,
      client_id: CLIENT_ID,
    });
    const resp = await fetchUp(url, {
      method: "POST",
      headers: {
        ...clientHeaders(ctx, ctx.cred),
        "content-type": "application/x-www-form-urlencoded",
        dpop: proof,
      },
      body: form.toString(),
    }, ctx.inst.proxy || "", { noProxy: ctx.inst.noProxy, ipFamily: ctx.inst.ipFamily });
    const text = await resp.text();
    if (!resp.ok) throw new Error(`freecode token refresh ${resp.status}: ${text.slice(0, 160)}`);
    const data = JSON.parse(text) as any;
    if (!data.access_token) throw new Error("freecode token refresh: no access_token");
    const ttl = (Number(data.expires_in) || 1800) * 1000;
    const nextRefresh = typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : ctx.cred.refreshToken;
    ctx.cred.refreshToken = nextRefresh;
    refreshOverrides.set(key, nextRefresh);
    tokens.set(key, { accessToken: data.access_token, refreshToken: nextRefresh, expiresAt: Date.now() + ttl });
    return String(data.access_token);
  })().finally(() => refreshLocks.delete(key));
  refreshLocks.set(key, p);
  return p;
}

async function accessToken(ctx: Ctx): Promise<string> {
  const key = ctx.accountKey;
  const cached = tokens.get(key);
  if (cached && cached.accessToken && cached.expiresAt - Date.now() > 30_000) return cached.accessToken;
  if (ctx.cred.accessToken && (ctx.cred.expiresAt ?? 0) - Date.now() > 30_000) {
    return ctx.cred.accessToken;
  }
  return refreshAccessToken(ctx);
}

async function doRequest(
  ctx: Ctx, method: string, origin: string, path: string, body?: string, extra?: Record<string, string>,
): Promise<Response> {
  const token = await accessToken(ctx);
  const url = origin + path;
  const headers: Record<string, string> = {
    ...clientHeaders(ctx, ctx.cred),
    ...(extra ?? {}),
    authorization: `DPoP ${token}`,
    dpop: dpopProof(ctx.cred.jwk, method, url, token, Date.now()),
  };
  if (typeof body === "string") headers["content-type"] = "application/json";
  return fetchUp(url, { method, headers, body }, ctx.inst.proxy || "", { noProxy: ctx.inst.noProxy, ipFamily: ctx.inst.ipFamily });
}

async function ensureRegistered(ctx: Ctx): Promise<void> {
  if (registered.has(ctx.accountKey)) return;
  const resp = await doRequest(ctx, "GET", ctx.apiOrigin, PATH_SESSION);
  const text = await resp.text();
  if (!resp.ok) throw new Error(`freecode get-session ${resp.status}: ${text.slice(0, 160)}`);
  registered.add(ctx.accountKey);
}

async function refreshVersion(ctx: Ctx): Promise<string> {
  const url = CHANNEL_RC;
  const resp = await fetchUp(url, { method: "GET", headers: { accept: "application/json" } }, ctx.inst.proxy || "", {
    noProxy: ctx.inst.noProxy, ipFamily: ctx.inst.ipFamily,
  }).catch(() => null);
  if (resp?.ok) {
    try {
      const wrap = (await resp.json()) as any;
      const raw = Buffer.from(String(wrap?.manifest ?? "").trim(), "base64").toString("utf8");
      const m = JSON.parse(raw) as any;
      if (typeof m?.version === "string" && m.version.startsWith("0.")) {
        versions.set(ctx.accountKey, m.version);
        ctx.cred.version = m.version;
        return m.version;
      }
    } catch { /* 渠道清单解析失败则保持当前版本号 */ }
  }
  return versions.get(ctx.accountKey) || ctx.cred.version || DEFAULT_CLIENT_VERSION;
}

function blockText(content: any): any[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (Array.isArray(content)) return content;
  if (content === undefined || content === null) return [];
  return [{ type: "text", text: JSON.stringify(content) }];
}
function normalizeClaudeMessages(messages: any[]): any[] {
  const out: any[] = [];
  for (const m of messages ?? []) {
    const blocks = blockText(m.content);
    if (blocks.length === 0) continue;
    const role = m.role === "assistant" ? "assistant" : "user";
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  }
  if (out.length && out[0].role !== "user") out.unshift({ role: "user", content: [{ type: "text", text: "继续" }] });
  return out;
}

export function buildFreecodePayload(model: string, body: Record<string, any>): Record<string, any> {
  const srcMessages = Array.isArray(body.messages)
    ? body.messages.map((m: any) => (m && m.role === "developer" ? { ...m, role: "system" } : m))
    : [];
  const { system, messages } = toClaudeMessages(srcMessages);
  const payload: Record<string, any> = {
    model,
    messages: normalizeClaudeMessages(messages),
    max_tokens: body.max_completion_tokens ?? body.max_tokens ?? 8192,
    stream: true,
  };
  if (system) payload.system = system;
  if (body.temperature !== undefined) payload.temperature = body.temperature;
  if (body.top_p !== undefined) payload.top_p = body.top_p;
  if (body.top_k !== undefined) payload.top_k = body.top_k;
  if (body.stop) payload.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  if (body.tools?.length) payload.tools = toClaudeTools(body.tools);
  const choice = body.tool_choice;
  if (choice === "auto" || choice === "none") payload.tool_choice = { type: choice };
  else if (choice === "required" || choice === "any") payload.tool_choice = { type: "any" };
  else if (choice && typeof choice === "object" && choice.function?.name) payload.tool_choice = { type: "tool", name: choice.function.name };
  return payload;
}

export class FreecodeTemplate implements Template {
  readonly type = "freecode";
  private apiOrigin: string;
  private authOrigin: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.apiOrigin = String(cfg.upstream ?? DEFAULT_API_ORIGIN).replace(/\/$/, "");
    this.authOrigin = String((cfg as any).auth_origin ?? DEFAULT_AUTH_ORIGIN).replace(/\/$/, "");
    this.modelsList = cfg.models ?? ["free"];
  }
  models(): string[] { return this.modelsList; }

  async chat(model: string, body: Record<string, any>, headers: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const cred = parseFreecodeCredential(instance.apiKey || "", instance);
    if (!cred) {
      record(400, instance.template, "freecode credential invalid", instance.id);
      return { status: 400, body: null, errorText: "freecode credential invalid: need apiKey = fcv3:<b64> or JSON {refreshToken,dpopPrivateJwk}" };
    }
    const accountKey = workspaceKey(instance.id, cred);
    const ctx: Ctx = { cred, accountKey, inst: instance, authOrigin: this.authOrigin, apiOrigin: this.apiOrigin };
    try {
      await ensureRegistered(ctx);
      const convKey = `${instance.id}\u0000${headers?.["x-session-id"] || headers?.["x-session-id".toLowerCase()] || createHash("sha256").update(JSON.stringify(body.messages?.[0] ?? body.messages?.[body.messages?.length - 1] ?? "")).digest("hex").slice(0, 16)}`;
      let conv = conversations.get(convKey);
      if (!conv) { conv = { id: randomUUID(), createdAt: Date.now() }; conversations.set(convKey, conv); }
      const payload = buildFreecodePayload(model, body);
      const extra = {
        "x-freecode-surface": "desktop",
        "x-freecode-conversation": conv.id,
        "x-freecode-conversation-created-at": String(conv.createdAt),
      };
      const doSend = async (): Promise<Response> => doRequest(ctx, "POST", ctx.apiOrigin, PATH_MESSAGES, JSON.stringify(payload), extra);
      let resp = await doSend();
      // 403 device_verification_required → 重登记录设备再试一次
      if (resp.status === 403) {
        const probe = await resp.clone().text().catch(() => "");
        if (probe.includes("device_verification_required")) {
          registered.delete(accountKey);
          await ensureRegistered(ctx);
          resp = await doSend();
        }
      }
      // 409 client_update_required → 拉版本清单更新版本再试一次
      if (resp.status === 409) {
        const probe = await resp.clone().text().catch(() => "");
        if (probe.includes("client_update_required") || probe.includes("client_update")) {
          await refreshVersion(ctx);
          resp = await doSend();
        }
      }
      // 401 access token 过期/吊销 → 清缓存刷新一次
      if (resp.status === 401) {
        tokens.delete(accountKey);
        ctx.cred.accessToken = undefined;
        resp = await doSend();
      }
      if (resp.ok && resp.body) {
        record(200, instance.template, undefined, instance.id);
        return {
          status: 200,
          body: claudeToOpenAIStream(resp.body, model),
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        };
      }
      const errText = await resp.clone().text().catch(() => "");
      record(resp.status, instance.template, errText.slice(0, 200), instance.id);
      log(instance.id, model, "status", resp.status);
      return { status: resp.status, body: resp.body, headers: upstreamHeaders(resp), errorText: errText.slice(0, 1000) };
    } catch (e) {
      const err = String((e as Error)?.message ?? e).slice(0, 300);
      record(502, instance.template, err, instance.id);
      log(instance.id, model, "error", err);
      return { status: 502, body: null, errorText: err, transport: true };
    }
  }
}

export const __test__ = {
  parseFreecodeCredential,
  dpopProof,
  computeIdentity,
  deriveSnapshot,
  collectSnapshot,
  identityHeader,
  buildFreecodePayload,
  normalizeClaudeMessages,
  __setFetch,
  __resetCachesForTest,
  identityFor,
  blockText,
};
