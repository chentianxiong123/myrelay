/**
 * deveco 模板 —— 把华为 DevEco Code 内置免费模型（GLM-5.1/GLM-5.3）接成
 * OpenAI 兼容上游。
 *
 * 移植自两个参考实现的协议层：
 *   - wenyinos/opencode-deveco（本地代理）：华为 OAuth 登录 + access token 缓存/刷新
 *   - ILVACM/DSH-Deveco2API（DSH LlmAdapter）：SSE 事件解析 + OpenAI 归一化
 *
 * DevEco 协议事实（P0 实测，来自 DSH-Deveco2API wire.ts 注释）：
 *   - POST https://cn.devecostudio.huawei.com/sse/codeGenie/maas/v2/chat/completions
 *     （流式）；/no-stream/chat/completions（非流式）
 *   - 最小必需头：authorization(Bearer accessToken) + Chat-Id(32hex) + content-type；
 *     可选 Session-Id / lang
 *   - SSE 帧前有 `id: N` 行（标准 OpenAI 客户端忽略，但要剥离才能透传干净）
 *   - 每帧都带 usage（OpenAI 只在末尾带一次）
 *   - 坏 token 返回 HTTP 200 + 裸 JSON {errorCode:4016}（不是 401）
 *   - 未知模型静默回落 deepseek-v4-flash
 *   - 消息 role 只接受 function/user/assistant/system/tool；developer 会被 400
 *   - tool_choice 只接受 auto/none/required；对象形式会 400
 *
 * 本模板不伪造认证：accessToken 由华为账号凭据刷新获得（照 opencode-deveco）。
 * 实例 apiKey 存 jwtToken（长期凭据），模板缓存 accessToken 30 分钟并自动刷新。
 */

import { randomBytes, randomUUID } from "node:crypto";
import { netFetch } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import { upstreamHeaders } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { providerLog } from "./log.ts";

const log = providerLog("deveco");

/**
 * 可注入的请求函数。默认走 netFetch；单测可替换为 mock 避免打真实上游。
 */
let fetchUp: typeof netFetch = netFetch;
export function __setFetch(fn: typeof netFetch): void {
  fetchUp = fn;
}

const DEVECO_BASE_URL = "https://cn.devecostudio.huawei.com";
const DEVECO_API_PREFIX = "/sse/codeGenie/maas/v2";
/** jwtToken 检查/刷新端点（照 opencode-deveco auth-login；注意不是浏览器登录页 apply）。 */
const JWT_TOKEN_CHECK_PATH = "authrouter/auth/api/jwToken/check";
/** 照 opencode-deveco LOGIN_USER_AGENT：auth 服务按浏览器 UA 判活。 */
const LOGIN_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/** 照 opencode-deveco PLUGIN_VERSION：modelConfig 的 pluginVersion 用真实版本。 */
const DEVECO_PLUGIN_VERSION = "1.5.7";
/** access token 有效期（照 opencode-deveco ACCESS_TOKEN_EXPIRES_MS）。 */
const ACCESS_TOKEN_TTL_MS = 30 * 60 * 1000;
/** jwt 提前刷新余量（exp 前这么多毫秒就刷新）。 */
const JWT_REFRESH_LEAD_MS = 5 * 60 * 1000;

/** 初始回退模型（目录仍动态刷新；此值=当前真实目录里未被 blacklist 的模型）。 */
const DEFAULT_MODELS = ["DeepSeek-V4.1-Flash-1017"];

/** modelConfig 目录缓存 TTL。 */
const CATALOG_TTL_MS = 5 * 60 * 1000;

/** 实例级缓存的 access token（jwtToken → {token, expires}）。 */
const accessCache = new Map<string, { token: string; expires: number }>();
/** 实例级缓存的模型目录（jwtToken → {models, expires}）。 */
const catalogCache = new Map<string, { models: string[]; expires: number }>();

/** 32 位小写 hex（Chat-Id / Session-Id 形状，对齐 deveco 的 uuid32）。 */
function uuid32(): string {
  return randomUUID().replace(/-/g, "");
}

function now(): number {
  return Date.now();
}

/** JWT payload 解码（不验签——华为签发，仅读 exp）。 */
function jwtExp(token: string): number | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(
      b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), "="),
      "base64",
    ).toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    return typeof parsed.exp === "number" ? parsed.exp : null;
  } catch {
    return null;
  }
}

/** 归一化 OpenAI body 到 DevEco 接受的形状。 */
function normalizeBody(body: Record<string, unknown>): Record<string, unknown> {  const out: Record<string, unknown> = { ...body };

  // developer → system（DevEco Role 枚举无 developer，会 400）
  if (Array.isArray(out.messages)) {
    out.messages = (out.messages as Array<Record<string, unknown>>).map((m) => {
      if (m?.role === "developer") return { ...m, role: "system" };
      return m;
    });
  }

  // tool_choice 对象 → 枚举（auto/none/required）
  const tc = out.tool_choice;
  if (tc && typeof tc === "object") {
    const type = (tc as Record<string, unknown>).type;
    if (type === "auto" || type === "none" || type === "required") out.tool_choice = type;
    else out.tool_choice = "auto";
  }

  // max_completion_tokens → max_tokens（DevEco 只认后者）
  if (out.max_completion_tokens !== undefined && out.max_tokens === undefined) {
    out.max_tokens = out.max_completion_tokens;
    delete out.max_completion_tokens;
  }

  return out;
}

/** 解析 modelConfig 响应，返回暴露的 model_id 列表（blacklist 过滤）。 */
function parseCatalogModelIds(raw: Record<string, unknown>): string[] {
  const body = raw.body as Record<string, unknown> | undefined;
  if (!body) return [];
  const innerModels = body.inner_models;
  if (!Array.isArray(innerModels)) return [];
  const seen = new Set<string>();
  let blacklist: string[] = [];
  const ids: string[] = [];
  for (const group of innerModels) {
    const g = group as Record<string, unknown>;
    const configs = g.model_configs;
    if (Array.isArray(configs)) {
      for (const config of configs) {
        const c = config as Record<string, unknown>;
        const modelId = typeof c.model_id === "string" ? c.model_id : "";
        if (modelId && !seen.has(modelId)) {
          seen.add(modelId);
          ids.push(modelId);
        }
      }
    }
    const taskMap = g.task_default_model_map as Record<string, unknown> | undefined;
    if (taskMap && typeof taskMap.blacklist === "string" && taskMap.blacklist) {
      blacklist = taskMap.blacklist.split(",").map((s) => s.trim()).filter(Boolean);
    }
  }
  return ids.filter((id) => !blacklist.includes(id));
}

/** deveco 模板 —— 每个实例一个华为账号（apiKey = jwtToken）。 */
export class DevecoTemplate implements Template {
  readonly type = "deveco";
  private base: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? DEVECO_BASE_URL).replace(/\/+$/, "");
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
  }

  /** 用 jwtToken 刷新 accessToken（照 opencode-deveco refreshToken）。 */
  private async refreshAccessToken(jwtToken: string): Promise<string | null> {
    // jwt 本身过期（或距过期 < 5 分钟）→ 直接失败，让调用方提示重新登录
    const exp = jwtExp(jwtToken);
    if (exp && now() >= exp * 1000 - JWT_REFRESH_LEAD_MS) return null;
    try {
      const res = await fetchUp(`${this.base}/${JWT_TOKEN_CHECK_PATH}`, {
        method: "GET",
        headers: {
          refresh: "true",
          jwtToken,
          "User-Agent": LOGIN_USER_AGENT,
          "accept-language": "zh-CN",
        },
      });
      if (!res.response.ok) return null;
      const data = (await res.response.json()) as Record<string, unknown>;
      const info = data.userInfo as Record<string, unknown> | undefined;
      if (!data.status || !info) return null;
      return typeof info.accessToken === "string" ? info.accessToken : null;
    } catch (e) {
      log("refresh", "error", String(e).slice(0, 120));
      return null;
    }
  }

  /** 取有效 accessToken（缓存命中且未过期则直接用，否则刷新）。 */
  private async accessTokenFor(instance: InstanceConfig): Promise<string | null> {
    const jwtToken = instance.apiKey || instance.apiKeys?.[0] || "";
    if (!jwtToken) return null;
    const cached = accessCache.get(jwtToken);
    if (cached && now() < cached.expires) return cached.token;
    const token = await this.refreshAccessToken(jwtToken);
    if (token) {
      accessCache.set(jwtToken, { token, expires: now() + ACCESS_TOKEN_TTL_MS });
    }
    return token;
  }

  /**
   * 动态模型目录：GET /codeGenie/modelConfig → 解析 inner_models[].model_configs[].model_id
   * → blacklist 过滤。缓存 TTL 5 分钟。失败回退静态默认。
   * 成功时更新 this.modelsList，使同步 models() 返回最新目录。
   */
  private async catalogFor(instance: InstanceConfig): Promise<string[]> {
    const jwtToken = instance.apiKey || instance.apiKeys?.[0] || "";
    if (!jwtToken) return this.modelsList;
    const cached = catalogCache.get(jwtToken);
    if (cached && now() < cached.expires) return cached.models;
    const access = await this.accessTokenFor(instance);
    if (!access) return this.modelsList;
    try {
      const url = `${this.base}/codeGenie/modelConfig?localVersion=0&pluginVersion=CLI.${DEVECO_PLUGIN_VERSION}`;
      const res = await fetchUp(url, {
        method: "GET",
        headers: { authorization: `Bearer ${access}` },
      });
      if (!res.response.ok) return this.modelsList;
      const data = (await res.response.json()) as Record<string, unknown>;
      const ids = parseCatalogModelIds(data);
      if (ids.length > 0) {
        this.modelsList = ids;
        catalogCache.set(jwtToken, { models: ids, expires: now() + CATALOG_TTL_MS });
        log("catalog", "models", ids.length, "dynamic", true);
      }
      return this.modelsList;
    } catch (e) {
      log("catalog", "fetch-error", String(e).slice(0, 120));
      return this.modelsList;
    }
  }

  models(): string[] {
    return this.modelsList;
  }

  async chat(
    model: string,
    body: Record<string, unknown>,
    _headers: Record<string, string> | undefined,
    instance: InstanceConfig,
  ): Promise<ChatResult> {
    const modelId = model.startsWith("deveco/") ? model.slice("deveco/".length) : model;
    const access = await this.accessTokenFor(instance);
    if (!access) {
      log(instance.id, modelId, "no-access-token");
      return {
        status: 401,
        body: null,
        errorText: "deveco instance missing/expired jwtToken (run deveco auth login, or set apiKey=jwtToken)",
      };
    }

    // 动态模型目录：首包刷新（后台更新 this.modelsList，不阻塞当前请求）
    void this.catalogFor(instance).catch(() => {});

    const stream = body.stream === true;
    const upstreamPath = stream
      ? `${DEVECO_API_PREFIX}/chat/completions`
      : `${DEVECO_API_PREFIX}/no-stream/chat/completions`;
    const url = `${this.base}${upstreamPath}`;

    const headers: Record<string, string> = {
      authorization: `Bearer ${access}`,
      "content-type": "application/json",
      "Chat-Id": uuid32(),
      "Session-Id": uuid32(),
      lang: "en",
    };

    const request = normalizeBody({ ...body, model: modelId });

    let resp: Response;
    let via: string | null = null;
    try {
      const result = await fetchUp(
        url,
        { method: "POST", headers, body: JSON.stringify(request) },
        instance.proxy || "",
        { noProxy: instance.noProxy, ipFamily: instance.ipFamily },
      );
      resp = result.response;
      via = result.via;
    } catch (e) {
      const err = String(e).slice(0, 120);
      log(instance.id, modelId, "fetch-error", err);
      record(502, instance.template, err, instance.id);
      return { status: 502, body: null, errorText: err, transport: true };
    }

    record(resp.status, instance.template, undefined, instance.id);
    log(instance.id, modelId, "status", resp.status, stream ? "stream" : "json",
      via ? `via=${via.slice(0, 32)}` : "direct");

    // DevEco 坏 token：HTTP 200 + 裸 JSON errorCode:4016 → 转 401
    if (resp.status === 200) {
      const ct = resp.headers.get("content-type") ?? "";
      if (!ct.includes("text/event-stream")) {
        const text = await resp.clone().text();
        if (text.includes("errorCode") && text.includes("4016")) {
          log(instance.id, modelId, "auth", "errorCode:4016 (expired access token)");
          accessCache.delete(instance.apiKey || "");
          return {
            status: 401,
            body: null,
            errorText: "deveco access token rejected (errorCode:4016); token will refresh on next call",
          };
        }
      }
    }

    const out: Record<string, string> = upstreamHeaders(resp);

    // 流式：剥离 SSE 帧前的 `id: N` 行，透传 data: {...}
    if (stream) {
      return { status: resp.status, body: stripSseIdLines(resp.body), headers: out };
    }
    return { status: resp.status, body: resp.body, headers: out };
  }
}

/** 把 SSE 流里的 `id: N` 行剥离（DevEco 每帧前带；标准 OpenAI 客户端忽略）。 */
function stripSseIdLines(
  stream: ReadableStream<Uint8Array> | null,
): ReadableStream<Uint8Array> | null {
  if (!stream) return null;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = stream.getReader();
      let buffer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          // 按行处理，保留残段
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (line.startsWith("id: ")) continue; // 剥 id: N 行
            if (line.length > 0) controller.enqueue(encoder.encode(line + "\n"));
          }
        }
        if (buffer.length > 0 && !buffer.startsWith("id: ")) {
          controller.enqueue(encoder.encode(buffer));
        }
      } catch (e) {
        controller.error(e);
      } finally {
        controller.close();
        reader.releaseLock();
      }
    },
  });
}

/** 测试探针。 */
export const __test__ = { uuid32, jwtExp, normalizeBody, parseCatalogModelIds, __setFetch };
