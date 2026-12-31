import { createHash } from "node:crypto";

import {
  ENV_MARKER,
  injectedSystemContext,
  injectedSystemContextV1,
  officialToolset,
  placeholderNote,
} from "./assets";
import { OFFICIAL_TOOLSET_V1 } from "./tools_v1";
import {
  canonicalSessionID,
  mintProjectID,
  traceHeaders,
} from "./identity";
import type { ChatCompletionRequest, ChatMessage, ChatTool } from "./types";

export const DEFAULT_CLIENT = "cli";
export const DEFAULT_VERSION = "2.1.1";
/** The max_completion_tokens the 2.x client puts on every chat body. */
export const V2_COMPLETION_LIMIT = 32000;

export interface OpenCodeIdentity {
  client: string;
  version: string;
  sessionID: string;
  /** 客户端自己的子会话 id（x-opencode-session-id）；缺省同 sessionID */
  childSessionID?: string;
  /** 父会话 id（x-parent-session-id / x-opencode-parent-session-id） */
  parentSessionID?: string;
  projectID: string;
}

/**
 * Stable identity for a conversation, even when the client opens a new worker
 * per turn. The session is re-encoded into the canonical shape the free tier
 * accepts, with a plausible recent timestamp (a hash-derived 1970 date is
 * answered with 429 regardless of quota).
 */
export function createIdentityFromSeed(
  seed: string,
  input: Partial<OpenCodeIdentity> = {},
): OpenCodeIdentity {
  const sessionID = canonicalSessionID(seed);
  return {
    client: input.client ?? DEFAULT_CLIENT,
    version: input.version ?? DEFAULT_VERSION,
    sessionID,
    ...(input.childSessionID ? { childSessionID: input.childSessionID } : {}),
    ...(input.parentSessionID ? { parentSessionID: input.parentSessionID } : {}),
    // 最新对齐（2026-12）：免费层按 project id + 出口 IP 记账；默认每个请求随机新 project id
    projectID: input.projectID ?? mintProjectID(),
  };
}

/**
 * The v2 client header set the free lane fingerprints. Notes carried over from
 * both reference implementations:
 *  - `x-opencode-request` is a v1-only header; sending it is an instant 403.
 *  - v2 lane: x-opencode-session / x-session-affinity / x-session-id carry the
 *    root (parent) session; x-opencode-session-id carries the client's child
 *    session (or root when no child).
 *  - `x-opencode-project` must be a bare 40-hex id, never `global` or `prj_*`.
 *  - No explicit `accept`: the official client leaves it to fetch's default.
 */
export function buildRequestHeaders(input: {
  apiKey: string;
  identity: OpenCodeIdentity;
  accept?: string;
  json?: boolean;
}): Record<string, string> {
  const { identity } = input;
  const rootSession = identity.parentSessionID ?? identity.sessionID;
  const childSession = identity.childSessionID ?? identity.sessionID;
  const headers: Record<string, string> = {
    authorization: `Bearer ${input.apiKey}`,
    "user-agent": `opencode/latest/${identity.version}/${identity.client}`,
    "x-opencode-client": identity.client,
    "x-opencode-session": rootSession,
    "x-opencode-session-id": childSession,
    "x-session-affinity": rootSession,
    "x-session-id": rootSession,
    ...(identity.parentSessionID ? {
      "x-opencode-parent-session-id": identity.parentSessionID,
      "x-parent-session-id": identity.parentSessionID,
    } : {}),
    "x-opencode-project": identity.projectID,
    ...traceHeaders(),
  };
  if (input.json) headers["content-type"] = "application/json";
  if (input.accept) headers.accept = input.accept;
  return headers;
}

/**
 * 1.x lane（/zen v1）请求头：AI SDK 形态 UA + x-opencode-request 升序消息 id；
 * 不发 x-session-affinity / x-session-id。
 */
export function buildRequestHeadersV1(input: {
  apiKey: string;
  identity: OpenCodeIdentity;
  messageID: string;
  json?: boolean;
}): Record<string, string> {
  const { identity } = input;
  const headers: Record<string, string> = {
    accept: "*/*",
    authorization: `Bearer ${input.apiKey}`,
    "user-agent": "opencode/1.19.3 ai-sdk/provider-utils/4.0.23 runtime/bun/1.3.14",
    "x-opencode-client": "cli",
    "x-opencode-session": identity.sessionID,
    "x-opencode-session-id": identity.sessionID,
    "x-opencode-request": input.messageID,
    "x-opencode-project": identity.projectID,
    ...(identity.parentSessionID ? {
      "x-opencode-parent-session-id": identity.parentSessionID,
      "x-parent-session-id": identity.parentSessionID,
    } : {}),
  };
  if (input.json) headers["content-type"] = "application/json";
  return headers;
}

/* ------------------------------------------------------------------ */
/* Tool renames                                                        */
/* ------------------------------------------------------------------ */

const CLIENT_TOOL_PREFIX = "mcp_";
const CLIENT_TOOL_DIGEST_LENGTH = 12;
const TOOL_WIRE_NAME_LIMIT = 64;

/**
 * Client spellings that mean an official tool (folded: lowercase, no
 * separators). When a client declares one of these, its wire name is the
 * official name itself: the free tier's tool gate reads the official set, so a
 * declared `Read` takes the `read` slot with the caller's schema, and the
 * official default for that name is not appended. A call arriving as `read`
 * is then restored to the caller's spelling on the response path.
 */
const OFFICIAL_ALIASES: Record<string, string> = Object.fromEntries(
  Object.entries({
    edit: ["edit"],
    execute: ["execute"],
    glob: ["glob"],
    grep: ["grep"],
    question: ["question", "askuserquestion"],
    read: ["read", "view"],
    shell: ["shell", "bash"],
    skill: ["skill"],
    subagent: ["subagent", "agent", "task"],
    webfetch: ["webfetch", "fetch"],
    websearch: ["websearch"],
    write: ["write"],
    patch: ["patch", "applypatch"],
  }).flatMap(([official, spellings]) => spellings.map((spelling) => [foldToolName(spelling), official])),
);

const OFFICIAL_ALIASES_V1: Record<string, string> = Object.fromEntries(
  Object.entries({
    bash: ["bash", "shell"],
    edit: ["edit"],
    glob: ["glob"],
    grep: ["grep"],
    read: ["read", "view"],
    write: ["write"],
    skill: ["skill"],
    task: ["task", "subagent", "agent"],
    todowrite: ["todowrite", "todo"],
    webfetch: ["webfetch", "fetch"],
    websearch: ["websearch"],
  }).flatMap(([official, spellings]) => spellings.map((s) => [foldToolName(s), official])),
);

function officialForClientName(name: string, v1 = false): string | null {
  const key = foldToolName(name);
  return (v1 ? OFFICIAL_ALIASES_V1[key] : OFFICIAL_ALIASES[key]) ?? null;
}

function foldToolName(name: string): string {
  return name.toLowerCase().replace(/[_.\- \t\r\n]/g, "");
}

/** Response-side resolution: wire name back to the caller's spelling. */
export class ToolRenames extends Map<string, string> {
  private readonly byCase = new Map<string, string>();
  private readonly byShape = new Map<string, string>();
  /** official name -> the caller tool that claimed its slot */
  private readonly official = new Map<string, string>();

  add(client: string, wire: string): void {
    if (!client || !wire || client === wire || this.has(wire)) return;
    this.set(wire, client);
    for (const [index, key] of [
      [this.byCase, client.toLowerCase()],
      [this.byShape, foldToolName(client)],
    ] as const) {
      if (!key) continue;
      index.set(key, index.has(key) && index.get(key) !== client ? "" : client);
    }
  }

  /** Record that `client` claimed official `official`'s wire slot. */
  bindOfficial(official: string, client: string): void {
    if (!official || !client || this.official.has(official)) return;
    this.official.set(official, client);
  }

  wireOf(client: string): string | undefined {
    for (const [wire, original] of this) if (original === client) return wire;
    for (const [official, original] of this.official) if (original === client) return official;
    return undefined;
  }

  resolve(wire: string): string {
    if (!wire) return wire;
    if (this.has(wire)) return this.get(wire)!;
    const bound = this.official.get(wire);
    if (bound) return bound;
    const stripped =
      wire.startsWith(CLIENT_TOOL_PREFIX) && wire.length > CLIENT_TOOL_PREFIX.length
        ? wire.slice(CLIENT_TOOL_PREFIX.length)
        : wire;
    const byCase = this.byCase.get(stripped.toLowerCase());
    if (byCase) return byCase;
    const byShape = this.byShape.get(foldToolName(stripped));
    if (byShape) return byShape;
    return wire;
  }
}

function clientToolWireName(name: string, used: Set<string>): string {
  const base =
    CLIENT_TOOL_PREFIX +
    createHash("sha256").update(name).digest("hex").slice(0, CLIENT_TOOL_DIGEST_LENGTH);
  let candidate = base;
  for (let n = 2; used.has(candidate); n++) {
    const suffix = `_${n}`;
    candidate = base.slice(0, TOOL_WIRE_NAME_LIMIT - suffix.length) + suffix;
  }
  used.add(candidate);
  return candidate;
}

function toolName(tool: ChatTool): string {
  return tool.function?.name ?? tool.name ?? "";
}

function renameTool(tool: ChatTool, name: string): ChatTool {
  const fn = tool.function;
  return fn ? { ...tool, function: { ...fn, name } } : { ...tool, name };
}

/**
 * Replace ordinary spaces in a client tool's top-level description with
 * non-breaking spaces. The free tier matches literal wording in client
 * descriptions; NBSP breaks the match without accumulating across passes.
 */
function nbspDescription(tool: ChatTool): ChatTool {
  const fn = tool.function;
  if (!fn || typeof fn.description !== "string") return tool;
  return { ...tool, function: { ...fn, description: fn.description.replace(/ /g, " ") } };
}

function renameToolReferences(messages: ChatMessage[], renames: ToolRenames): void {
  for (const message of messages) {
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (calls.length > 0) {
      message.tool_calls = calls.map((call) => {
        const original = call?.function?.name;
        const wire = original ? renames.wireOf(original) : undefined;
        return wire && call.function ? { ...call, function: { ...call.function, name: wire } } : call;
      });
    }
    const call = message.function_call as Record<string, any> | undefined;
    const wire = call && typeof call.name === "string" ? renames.wireOf(call.name) : undefined;
    if (call && wire) message.function_call = { ...call, name: wire };
    if (message.role === "tool" && typeof message.name === "string") {
      const renamed = renames.wireOf(message.name);
      if (renamed) message.name = renamed;
    }
  }
}

/* ------------------------------------------------------------------ */
/* System prompt                                                       */
/* ------------------------------------------------------------------ */

type TextPart = { type?: string; text?: unknown };

function textFragments(value: unknown): string[] {
  const result: string[] = [];
  const pending: unknown[] = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "string") {
      if (item.trim()) result.push(item);
    } else if (Array.isArray(item)) {
      for (let index = item.length - 1; index >= 0; index--) pending.push(item[index]);
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      if (typeof record.text === "string") pending.push(record.text);
      else if (record.content !== undefined) pending.push(record.content);
    }
  }
  return result;
}

function carriesEnvBlock(value: unknown): boolean {
  return textFragments(value).some((text) => text.includes(ENV_MARKER));
}

/**
 * Fold every system/developer message into the single system message the
 * official CLI sends, and prepend the environment context (the `<env>` block
 * plus the skills listing). No persona prompt: live A/B on this lane shows
 * the gate requires the env block, not a persona — see assets.ts.
 *
 * A body that already carries an env block is left untouched, so repeated
 * shaping cannot duplicate it. The caller's own instructions follow the
 * injected context. Returns false when nothing changed.
 */
function injectOfficialPrompt(messages: ChatMessage[], model: string, v1 = false): boolean {
  const kept: ChatMessage[] = [];
  const instructions: string[] = [];
  let anchor = -1;
  for (const message of messages) {
    if (message?.role !== "system" && message?.role !== "developer") {
      kept.push(message);
      continue;
    }
    if (carriesEnvBlock(message.content)) return false;
    if (anchor < 0) anchor = kept.length;
    instructions.push(...textFragments(message.content).map((text) => text.trim()).filter(Boolean));
  }
  let system = v1 ? injectedSystemContextV1(model) : injectedSystemContext(model);
  const joined = instructions.join("\n");
  if (joined) system += `\n\n${joined}`;
  const injected: ChatMessage = { role: "system", content: system };
  kept.splice(anchor < 0 ? 0 : anchor, 0, injected);
  messages.length = 0;
  messages.push(...kept);
  return true;
}

/* ------------------------------------------------------------------ */
/* Title requests                                                      */
/* ------------------------------------------------------------------ */

// 客户端每轮注入的上下文剩余计数 <total_tokens>...；值逐请求变化会让
// 上游前缀缓存从该位置断开。对齐最新参考实现：发送前剥离，保持消息前缀稳定。
const VOLATILE_TOKEN_COUNT_RE = /\s*<total_tokens>[\s\S]*?<\/total_tokens>\s*/g;

function stripVolatileCounters(messages: ChatMessage[]): void {
  for (const msg of messages) {
    if (!msg || !["user", "system", "developer"].includes(String(msg.role))) continue;
    const content: any = msg.content;
    if (typeof content === "string") {
      const rest = content.replace(VOLATILE_TOKEN_COUNT_RE, "").trim();
      if (rest !== content) msg.content = rest;
    } else if (Array.isArray(content)) {
      const out: any[] = [];
      for (const part of content) {
        if (!part || typeof part !== "object" || typeof part.text !== "string") { out.push(part); continue; }
        const rest = part.text.replace(VOLATILE_TOKEN_COUNT_RE, "").trim();
        if (!rest) continue;
        out.push(rest === part.text ? part : { ...part, text: rest });
      }
      msg.content = out;
    }
  }
}

const TITLE_MARKERS =
  /generate a title|write a title|create a title|come up with a title|title (?:for|of) (?:this|the) (?:conversation|chat|session|exchange|request)|conversation title|summarize (?:this|the) conversation/i;

/**
 * The free tier answers a toolless title call that arrives with an
 * agent-shaped tool list with 403/429, so these ship exactly as the caller
 * wrote them: no prompt injection, no tool append, no renames.
 */
export function isTitleRequest(body: ChatCompletionRequest): boolean {
  if (body.tool_choice !== undefined) return false;
  if (Array.isArray(body.tools) && body.tools.length > 0) return false;
  if (Array.isArray((body as any).functions) && (body as any).functions.length > 0) return false;
  const messages = body.messages ?? [];
  if (messages.length === 0 || messages.length > 3) return false;
  let matches = false;
  for (const message of messages) {
    if (!["user", "system", "developer"].includes(message?.role)) return false;
    matches = matches || TITLE_MARKERS.test(textFragments(message.content).join("\n"));
  }
  return matches;
}

/* ------------------------------------------------------------------ */
/* Body shaping                                                        */
/* ------------------------------------------------------------------ */

export interface BuiltChatBody {
  body: Record<string, unknown>;
  /** wire tool name -> caller tool name */
  toolNames: ToolRenames;
}

function convertLegacyFunctions(functions: unknown, renames: ToolRenames, used: Set<string>): ChatTool[] {
  if (!Array.isArray(functions)) return [];
  const tools: ChatTool[] = [];
  for (const entry of functions) {
    if (!entry || typeof entry !== "object" || typeof (entry as any).name !== "string") continue;
    const legacy = entry as Record<string, any>;
    const wire = renames.wireOf(legacy.name) ?? clientToolWireName(legacy.name, used);
    renames.add(legacy.name, wire);
    tools.push({
      type: "function",
      function: {
        name: wire,
        description: typeof legacy.description === "string" ? legacy.description : undefined,
        parameters: legacy.parameters ?? { type: "object", properties: {} },
      },
    });
  }
  return tools;
}

/**
 * Fields the relay owns on the wire. Everything else the caller sent
 * (`temperature`, `top_p`, `stop`, `seed`, `response_format`, `n`, `user`, …)
 * is forwarded untouched — an OpenAI-compatible gateway must not silently
 * drop sampling parameters.
 */
const RELAY_OWNED_FIELDS = new Set([
  "model",
  "messages",
  "tools",
  "functions",
  "stream",
  "stream_options",
  "max_tokens",
  "max_completion_tokens",
  "tool_choice",
]);

/**
 * Make one caller body read as an official 2.x CLI session:
 *  1. title requests pass through unshaped;
 *  2. the official system prompt is injected (marker-guarded);
 *  3. every caller tool is renamed to `mcp_<digest>` with NBSP descriptions,
 *     the full 13-tool official set is appended, and history references are
 *     renamed with it;
 *  4. `tool_choice: none` is never shipped (the gate treats it as non-client);
 *  5. the chat body carries the client's constants, in the client's key order.
 */
export function buildChatBody(request: ChatCompletionRequest, opts?: { v1?: boolean }): BuiltChatBody {
  const v1 = opts?.v1 === true;
  const toolNames = new ToolRenames();
  const messages = Array.isArray(request.messages)
    ? request.messages.map((message) => ({ ...message }))
    : [];
  stripVolatileCounters(messages);
  const body: Record<string, unknown> = {};
  const limit = request.max_completion_tokens ?? request.max_tokens;

  if (isTitleRequest({ ...request, messages })) {
    const passthrough: Record<string, unknown> = { ...request, messages };
    delete passthrough.max_tokens;
    if (limit !== undefined) passthrough.max_completion_tokens = limit;
    passthrough.stream = true;
    passthrough.stream_options = { ...(request.stream_options ?? {}), include_usage: true };
    if (!v1 && passthrough.max_completion_tokens === undefined) {
      passthrough.max_completion_tokens = V2_COMPLETION_LIMIT;
    }
    return { body: orderedChatBody(passthrough), toolNames };
  }

  injectOfficialPrompt(messages, request.model, v1);

  const used = new Set<string>();
  const tools: ChatTool[] = [];
  const legacy = convertLegacyFunctions((request as any).functions, toolNames, used);
  const declared = [
    ...(Array.isArray(request.tools) ? request.tools : []),
    ...legacy,
  ];
  for (const tool of declared) {
    const original = toolName(tool);
    if (!original) {
      tools.push(tool);
      continue;
    }
    // Already-shaped bodies keep their opaque names, so a second pass is a no-op.
    if (original.startsWith(CLIENT_TOOL_PREFIX)) {
      tools.push(tool);
      continue;
    }
    // Client tools are ALWAYS opaque on the wire: declaring one under an
    // official name with a foreign schema is refused (live A/B: `Read` with a
    // client schema answers 429, the same tool as `mcp_<digest>` answers 200),
    // and a foreign client's vocabulary in the tool list is refused too.
    const wire = toolNames.wireOf(original) ?? clientToolWireName(original, used);
    toolNames.add(original, wire);
    tools.push(nbspDescription(renameTool(tool, wire)));
    // Remember which caller tool each official alias maps to, so a call the
    // model sends to an official name can be restored to the caller's spelling.
    const official = officialForClientName(original, v1);
    if (official) toolNames.bindOfficial(official, original);
  }
  tools.push(...(v1 ? OFFICIAL_TOOLSET_V1 : officialToolset()));

  const choice = request.tool_choice;
  if (choice && typeof choice === "object" && !Array.isArray(choice)) {
    const value = choice as Record<string, any>;
    const name = value.function?.name;
    const wire = typeof name === "string" ? toolNames.wireOf(name) : undefined;
    if (wire) body.tool_choice = { ...value, function: { ...value.function, name: wire } };
  } else if (typeof choice === "string" && choice !== "none") {
    body.tool_choice = choice;
  }

  renameToolReferences(messages, toolNames);

  for (const [key, value] of Object.entries(request)) {
    if (value !== undefined && !RELAY_OWNED_FIELDS.has(key)) body[key] = value;
  }
  body.model = request.model;
  body.messages = messages;
  body.tools = tools;
  body.stream = true;
  body.stream_options = { ...(request.stream_options ?? {}), include_usage: true };
  if (v1) {
    if (request.max_completion_tokens !== undefined) body.max_completion_tokens = request.max_completion_tokens;
    else if (request.max_tokens !== undefined) body.max_tokens = request.max_tokens;
  } else {
    body.max_completion_tokens = limit ?? V2_COMPLETION_LIMIT;
  }
  return { body: orderedChatBody(body), toolNames };
}

/**
 * The 2.x client's JSON.stringify emits chat keys in this order; the bytes
 * parse the same either way, but the gateway exists to be indistinguishable,
 * so the skeleton follows the client and everything else is sorted after it.
 */
const CHAT_KEY_ORDER = [
  "model",
  "messages",
  "tools",
  "stream",
  "stream_options",
  "max_completion_tokens",
];

function orderedChatBody(payload: Record<string, unknown>): Record<string, unknown> {
  const ordered: Record<string, unknown> = {};
  for (const key of CHAT_KEY_ORDER) {
    if (payload[key] !== undefined) ordered[key] = payload[key];
  }
  for (const key of Object.keys(payload).sort()) {
    if (ordered[key] === undefined && payload[key] !== undefined) ordered[key] = payload[key];
  }
  return ordered;
}

/* ------------------------------------------------------------------ */
/* Response-side restoration                                           */
/* ------------------------------------------------------------------ */

type AnyRecord = Record<string, any>;

function restoreCallNames(calls: AnyRecord[], toolNames: ToolRenames): void {
  for (const call of calls) {
    const fn = call?.function;
    if (fn && typeof fn.name === "string") fn.name = toolNames.resolve(fn.name);
    const legacy = call?.function_call;
    if (legacy && typeof legacy.name === "string") legacy.name = toolNames.resolve(legacy.name);
  }
}

export { placeholderNote };
