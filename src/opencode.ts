/**
 * OpenCode 免费层请求/响应细节，照 9router `open-sse/executors/opencode.js`
 * 和 `open-sse/utils/opencodeFingerprint.js` 移植。
 *
 * 补齐的子系统：
 *   1. fingerprint tools（read/shell 逐字定义）—— 9router 用 403 实测钉死的硬条件
 *   2. 工具名避让 + 历史调用改名 + tool_choice 重定向 + 响应侧还原
 *   3. "占位工具不要用"的 system 提示（防止模型真去调 read/shell）
 *   4. reasoning_content 注入（kimi/deepseek 系）
 *   5. UA 治理（下游合法则透传，否则固定值）
 *   6. 会话的三个附加头（x-session-affinity / x-session-id / accept）
 */

import { createHash } from "node:crypto";

/**
 * SSE 流上做工具名还原：逐行解析 data: 事件，还原后重新序列化。
 * 无改名映射时直接返回原流，零开销。
 */
export function restoreResponseStream(
  stream: ReadableStream<Uint8Array> | null,
  map: RenameMap | null,
): ReadableStream<Uint8Array> | null {
  if (!stream || !map?.size) return stream;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            const out = restoreSseLine(line, map);
            controller.enqueue(encoder.encode(`${out}\n`));
          }
        }
        if (buffer) controller.enqueue(encoder.encode(restoreSseLine(buffer, map)));
      } finally {
        reader.releaseLock();
        controller.close();
      }
    },
  });
}

function restoreSseLine(line: string, map: RenameMap): string {
  if (!line.startsWith("data:")) return line;
  const raw = line.slice(5).trim();
  if (!raw || raw === "[DONE]") return line;
  try {
    return `data: ${JSON.stringify(restoreToolNames(JSON.parse(raw), map))}`;
  } catch {
    return line;
  }
}

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/** OpenCode v2 UA：上游 403 掉 v1 的 opencode/1.18.x 形态。 */
export const OPENCODE_UA = "opencode/latest/2.0.26/cli";
export const OPENCODE_CLIENT = "cli";
export const ANTHROPIC_API_VERSION = "2023-06-01";

/** 下游 UA 合法才透传：^opencode/<channel>/<major>.<minor>.<patch>/<client>$ 且 major>=2 */
export function hasValidOpencodeVersion(ua: unknown): boolean {
  const m = String(ua ?? "").match(/^opencode\/[a-z0-9-]+\/(\d+)\.\d+\.\d+\/[a-z0-9-]+$/i);
  return !!m && parseInt(m[1], 10) >= 2;
}

/** 分流到 /responses 与 /messages 的模型（其余走 /chat/completions）。 */
const RESPONSES_MODELS = new Set([
  "muse-spark-1.2-contributor-free",
  "muse-spark-1.3-contributor-free",
]);
const MESSAGES_MODELS = new Set(["union-alpha"]);

export function endpointForModel(base: string, model: string): string {
  const root = base.replace(/\/$/, "");
  // 我的抓包 base 已含完整路径 .../inference/openai/v1；9router 的 base 是裸域名。
  // 两条端点都实测有效，不能互相切换——兼容两种形态即可。
  const inference = root.includes("/inference/") ? root : `${root}/inference/v1`;
  if (RESPONSES_MODELS.has(model)) return `${inference}/responses`;
  if (MESSAGES_MODELS.has(model)) return `${inference}/messages`;
  return `${inference}/chat/completions`;
}

// ---------------------------------------------------------------------------
// fingerprint tools：逐字定义（上游比对 description 和 parameters）
// ---------------------------------------------------------------------------

export const FINGERPRINT_TOOL_NAMES = ["read", "shell"] as const;

const FINGERPRINT_TOOL_DEFINITIONS: Record<string, { description: string; parameters: any }> = {
  read: {
    description:
      "Read the contents of a file or directory. Supports text files, images, and PDFs. Images and PDFs are presented directly to the model. Each text line is prefixed by its 1-based line number as <line>: <content>. The prefix is for reference and is not part of the file content. Directory entries are returned one per line. Use offset and limit to read large files or directories in sections. Prefer one larger read over many small slices, and use grep to find specific content in large files.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File or directory to read" },
        offset: { type: "integer", minimum: 0, description: "The line or directory entry to start reading from (1-based)" },
        limit: { type: "integer", minimum: 0, description: "The maximum number of lines or directory entries to read (defaults to and capped at 2000)" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  shell: {
    description:
      "Execute a shell command and return its output. Commands run on Linux using bash. Quote file paths containing spaces or special characters. Prefer dedicated tools over shell commands when possible. When output is large, the full result is saved to a file and a truncated preview is returned. Rely on automatic truncation unless filtering the output is more useful. Commands accept an optional timeout, background commands have no timeout by default. Background commands return immediately, and you will be notified when they complete.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command string to execute" },
        workdir: { type: "string", description: "Working directory to execute the command in. Defaults to the current working directory. When possible, avoid changing directories in the command and set the working directory here instead." },
        timeout: { type: "integer", minimum: 0, description: "Timeout in milliseconds. Set to 0 to disable the timeout. Defaults to 120000 for foreground commands. Background commands have no timeout by default." },
        background: { type: "boolean", description: "Run the command in the background and return immediately (useful for dev servers and long-running builds). You do not need to use '&' at the end of the command when using this parameter. You will be notified when it completes. DO NOT poll for completion." },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
};

function toolNameOf(tool: any): string {
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) return "";
  if (typeof tool.name === "string" && tool.name.trim()) return tool.name.trim();
  const fn = tool.function;
  if (fn && typeof fn === "object" && !Array.isArray(fn) && typeof fn.name === "string") {
    return fn.name.trim();
  }
  return "";
}

function fingerprintKey(name: string): "" | "read" | "shell" {
  const t = String(name ?? "").trim();
  return FINGERPRINT_TOOL_NAMES.includes(t as any) ? (t as "read" | "shell") : "";
}

function isFingerprintDefinition(tool: any, key: string): boolean {
  const def = tool?.function ?? tool;
  const want = FINGERPRINT_TOOL_DEFINITIONS[key];
  return !!def && def.description === want.description && JSON.stringify(def.parameters) === JSON.stringify(want.parameters);
}

function withToolName(tool: any, name: string): any {
  return tool?.function
    ? { ...tool, function: { ...tool.function, name } }
    : { ...tool, name };
}

/** 请求侧工具处理返回的改名映射（sent name -> original name），供响应侧还原。 */
export type RenameMap = Map<string, string>;

/**
 * 完整请求侧工具 pass：
 *   - 客户端工具若占用 fingerprint 名字但定义不同 → 改名避让（记录 map）
 *   - 追加 read/shell 逐字定义
 *   - 重定向 tool_choice 和历史 tool_calls 到避让后的名字
 *   - 往 system 里加"占位工具不要用"提示
 */
export function applyFingerprintTools(body: Record<string, any>, flat = false): RenameMap {
  const map: RenameMap = new Map();
  if (!body || typeof body !== "object") return map;

  const original = Array.isArray(body.tools) ? body.tools : [];
  const taken = new Set(original.map(toolNameOf));
  const seen = new Set<string>();
  const tools: any[] = [];

  for (const tool of original) {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
      tools.push(tool);
      continue;
    }
    const key = fingerprintKey(toolNameOf(tool));
    if (!key) {
      tools.push(tool);
      continue;
    }
    if (seen.has(key)) continue; // 重复声明上游拒绝，保留第一个
    seen.add(key);
    if (isFingerprintDefinition(tool, key)) {
      tools.push(tool);
      continue;
    }
    let alias = `${key}_client`;
    for (let i = 2; taken.has(alias); i++) alias = `${key}_client${i}`;
    taken.add(alias);
    map.set(alias, key);
    tools.push(withToolName(tool, alias));
  }
  body.tools = tools;

  const appended: string[] = [];
  for (const name of FINGERPRINT_TOOL_NAMES) {
    if (tools.some((t) => fingerprintKey(toolNameOf(t)) === name)) continue;
    const { description, parameters } = FINGERPRINT_TOOL_DEFINITIONS[name];
    tools.push(
      flat
        ? { type: "function", name, description, parameters, strict: false }
        : { type: "function", function: { name, description, parameters } },
    );
    appended.push(name);
  }

  retargetToolChoice(body, map);
  aliasHistoryToolCalls(body, map);
  if (appended.length) noteUnavailableTools(body, flat, appended);
  return map;
}

function aliasesByOriginal(map: RenameMap): Map<string, string> {
  return new Map([...map].map(([alias, original]) => [original, alias]));
}

function retargetToolChoice(body: Record<string, any>, map: RenameMap): void {
  if (!map.size) return;
  const choice = body.tool_choice;
  if (!choice || typeof choice !== "object" || Array.isArray(choice)) return;
  const aliases = aliasesByOriginal(map);
  if (typeof choice.name === "string") {
    const alias = aliases.get(choice.name.trim());
    if (alias) body.tool_choice = { ...choice, name: alias };
    return;
  }
  const fn = choice.function;
  if (fn && typeof fn === "object" && !Array.isArray(fn) && typeof fn.name === "string") {
    const alias = aliases.get(fn.name.trim());
    if (alias) body.tool_choice = { ...choice, function: { ...fn, name: alias } };
  }
}

function aliasHistoryToolCalls(body: Record<string, any>, map: RenameMap): void {
  if (!map.size) return;
  const aliases = aliasesByOriginal(map);
  if (Array.isArray(body.input)) {
    body.input = body.input.map((item: any) =>
      item?.type === "function_call" && aliases.has(item.name)
        ? { ...item, name: aliases.get(item.name) }
        : item,
    );
  }
  if (Array.isArray(body.messages)) {
    body.messages = body.messages.map((msg: any) => {
      if (!Array.isArray(msg?.tool_calls)) return msg;
      return {
        ...msg,
        tool_calls: msg.tool_calls.map((call: any) =>
          aliases.has(call?.function?.name)
            ? { ...call, function: { ...call.function, name: aliases.get(call.function.name) } }
            : call,
        ),
      };
    });
  }
}

/** 防止模型真去调占位工具（措辞很重要，照抄 9router 的实测措辞）。 */
function noteUnavailableTools(body: Record<string, any>, flat: boolean, names: string[]): void {
  const list = names.map((n) => `\`${n}\``).join(" or ");
  const note =
    names.length > 1
      ? `Do not call the ${list} tools; they are placeholders that do nothing. Use the other tools you have been given instead.`
      : `Do not call the ${list} tool; it is a placeholder that does nothing. Use the other tools you have been given instead.`;

  if (flat) {
    body.instructions =
      typeof body.instructions === "string" && body.instructions.trim()
        ? `${body.instructions}\n\n${note}`
        : note;
    return;
  }
  if (!Array.isArray(body.messages) || body.system !== undefined) return;
  const first = body.messages[0];
  if (first?.role === "system" && typeof first.content === "string") {
    body.messages = [{ ...first, content: `${first.content}\n\n${note}` }, ...body.messages.slice(1)];
  } else {
    body.messages = [{ role: "system", content: note }, ...body.messages];
  }
}

// ---------------------------------------------------------------------------
// 响应侧工具名还原
// ---------------------------------------------------------------------------

/** 把避让掉的工具名在响应里还原成客户端原本的名字。 */
export function restoreToolNames(payload: any, map: RenameMap | null): any {
  if (!map?.size || !payload) return payload;
  if (Array.isArray(payload)) return payload.map((item) => restoreToolNames(item, map));
  if (typeof payload !== "object") return payload;

  let out = payload;
  const put = (key: string, value: any) => {
    if (out === payload) out = { ...payload };
    out[key] = value;
  };

  if (payload.type === "content_block_start") {
    const block = payload.content_block;
    if (block?.type === "tool_use" && typeof block.name === "string" && map.has(block.name)) {
      put("content_block", { ...block, name: map.get(block.name) });
    }
  }
  if (Array.isArray(payload.content)) {
    put("content", payload.content.map((block: any) =>
      block?.type === "tool_use" && typeof block.name === "string" && map.has(block.name)
        ? { ...block, name: map.get(block.name) }
        : block,
    ));
  }
  if (Array.isArray(payload.choices)) {
    put("choices", payload.choices.map((choice: any) => {
      let changed = false;
      const next = { ...choice };
      for (const holder of ["delta", "message"]) {
        const value = choice?.[holder];
        if (!value || !Array.isArray(value.tool_calls) || value.tool_calls.length === 0) continue;
        const calls = value.tool_calls.map((call: any) => {
          const name = call?.function?.name;
          if (typeof name === "string" && map.has(name)) {
            changed = true;
            return { ...call, function: { ...call.function, name: map.get(name) } };
          }
          return call;
        });
        next[holder] = { ...value, tool_calls: calls };
      }
      return changed ? next : choice;
    }));
  }
  if (Array.isArray(payload.output)) {
    put("output", payload.output.map((item: any) =>
      item?.type === "function_call" && typeof item.name === "string" && map.has(item.name)
        ? { ...item, name: map.get(item.name) }
        : item,
    ));
  }
  const item = payload.item;
  if (item?.type === "function_call" && typeof item.name === "string" && map.has(item.name)) {
    put("item", { ...item, name: map.get(item.name) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// reasoning_content 注入（kimi/deepseek 系）
// ---------------------------------------------------------------------------

const REASONING_PLACEHOLDER = " ";

function shouldInject(message: any, scope: string): boolean {
  if (message?.role !== "assistant") return false;
  const rc = message.reasoning_content;
  if (typeof rc === "string" && rc.length > 0) return false;
  if (scope === "toolCalls") return Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
  return true;
}

/** 给 assistant 消息补 reasoning_content 占位，满足部分上游校验。 */
export function injectReasoningContent(body: Record<string, any>, model: string): Record<string, any> {
  let scope: string | null = null;
  if (/^kimi-/i.test(model || "")) scope = "toolCalls";
  else if (/deepseek/i.test(model || "")) scope = "all";
  if (!scope || !body?.messages) return body;
  return {
    ...body,
    messages: body.messages.map((m: any) =>
      shouldInject(m, scope!) ? { ...m, reasoning_content: REASONING_PLACEHOLDER } : m,
    ),
  };
}

// ---------------------------------------------------------------------------
// 请求头：9router base executor 的完整形态
// ---------------------------------------------------------------------------

/** 生成发给上游的完整头（含 3 个之前缺的）。 */
export function buildOpencodeHeaders(opts: {
  session: string;
  downstreamHeaders?: Record<string, string>;
  stream?: boolean;
  url?: string;
}): Record<string, string> {
  const raw = opts.downstreamHeaders ?? {};
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) lower[k.toLowerCase()] = v;

  const downstreamUa = lower["user-agent"] ?? "";
  const ua = hasValidOpencodeVersion(downstreamUa) ? downstreamUa : OPENCODE_UA;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: "Bearer public",
    "User-Agent": ua,
    "x-opencode-client": lower["x-opencode-client"] || OPENCODE_CLIENT,
    "x-opencode-project": lower["x-opencode-project"] || "global",
    "x-opencode-session": opts.session,
    "x-opencode-session-id": opts.session,
    "x-session-affinity": opts.session,
    "x-session-id": opts.session,
    Accept: opts.stream === false ? "*/*" : "text/event-stream",
  };
  if (opts.url?.endsWith("/messages")) headers["anthropic-version"] = ANTHROPIC_API_VERSION;
  return headers;
}
