/**
 * 上游模型探测 —— 照 new-api 的思路：每个上游单独定义 /models 的路径规则，
 * 不做「猜版本段」这种模糊匹配。
 *
 * new-api 的做法（controller/channel_upstream_update.go）：
 *   Ali        → {base}/compatible-mode/v1/models
 *   Zhipu_v4   → {base}/api/paas/v4/models
 *   VolcEngine → {base}/v1/models
 *   Moonshot   → {base}/v1/models
 *   Gemini     → 专用 API（models.list + 去掉 models/ 前缀）
 *   Anthropic  → 无 /models（走 GetClaudeAuthHeader 单独处理）
 *   default    → {base}/v1/models
 *
 * 另外 new-api 会 sanitize 错误信息，避免把 key 带进日志/响应里。
 */
import type { TemplateConfig, InstanceConfig } from "./config.ts";
import { fetchVia } from "./net.ts";

/** 探测时的出口选项：直连出口 IP 族（有代理时由代理决定，这里忽略） */
export interface ProbeOpts {
  ipFamily?: "auto" | "ipv4" | "ipv6";
}

/** 探测结果 */
export interface ProbeResult {
  ok: boolean;
  url: string;
  count?: number;
  models?: string[];
  error?: string;
  status?: number;
  /** 该上游不支持 /models，需要手工填模型名 */
  unsupported?: boolean;
  /** 探测耗时（毫秒）。面板「测速」用它比较同一模板下各实例 / 出口的快慢 */
  elapsedMs?: number;
}

/**
 * 按上游决定 /models 的完整地址。
 * 优先用实例/模板自己声明的 probeUrl；否则按已知规则拼。
 */
export function buildModelsUrl(tpl: TemplateConfig, inst: InstanceConfig): { url: string; unsupported?: boolean } {
  // 1) 显式声明优先
  if ((tpl as any).modelsUrl) {
    return { url: String((tpl as any).modelsUrl) };
  }

  const raw = (tpl.upstream ?? "").replace(/\/+$/, "");
  if (!raw) return { url: "", unsupported: true };

  // 2) cloudflare：/ai/v1/* 只有 POST 推理端点，没有 GET /models（405 code 7001）。
  //    真正的模型目录是 Workers AI 的 /ai/models/search（只列 @cf/* 模型）。
  if (tpl.type === "cloudflare") {
    const acc = inst.accountId ? String(inst.accountId) : "";
    let base = raw.replace(/\{accountId\}/, acc);
    // 把已有的 /accounts/xxx/ 换成真实 id
    base = base.replace(/\/accounts\/[^/]+\//, `/accounts/${acc}/`);
    // 去掉 /ai/v1 尾巴，换成 /ai/models/search
    const apiRoot = base.replace(/\/ai\/v1$/, "");
    return { url: `${apiRoot}/ai/models/search` };
  }

  // 3) anthropic：真 Anthropic 没有 /models（只有 /v1/models 需要特殊 beta）
  //    minimax 的 anthropic 兼容层同理，直接标不支持
  if (tpl.type === "anthropic") {
    return { url: `${raw}/models`, unsupported: false };
  }

  // 4) 按主机名/模板名特化（对齐 new-api 的 switch）
  const host = hostOf(raw);
  const name = inst.template;

  // 智谱：/api/paas/v4 已经是完整版本段
  if (host.includes("bigmodel.cn")) {
    return { url: stripKnownSuffix(raw, ["/chat/completions"]) + "/models" };
  }
  // 火山方舟：v3 或 coding/v3
  if (host.includes("volces.com")) {
    return { url: stripKnownSuffix(raw, ["/chat/completions"]) + "/models" };
  }
  // 百度千帆 /v2
  if (host.includes("baidubce.com")) {
    return { url: stripKnownSuffix(raw, ["/chat/completions"]) + "/models" };
  }
  // 腾讯混元 /v1
  if (host.includes("hunyuan.cloud.tencent.com")) {
    return { url: stripKnownSuffix(raw, ["/chat/completions"]) + "/models" };
  }
  // 讯飞星火 /v1
  if (host.includes("xf-yun.com")) {
    return { url: stripKnownSuffix(raw, ["/chat/completions"]) + "/models" };
  }
  // 硅基流动 /v1
  if (host.includes("siliconflow")) {
    return { url: stripKnownSuffix(raw, ["/chat/completions"]) + "/models" };
  }
  // opencode：inference/openai/v1
  if (host.includes("opencode.ai")) {
    return { url: stripKnownSuffix(raw, ["/chat/completions"]) + "/models" };
  }
  // 5) 通用兜底（对齐 new-api default）：
  //    已经以版本段结尾 → 直接 /models；否则补 /v1/models
  const clean = stripKnownSuffix(raw, ["/chat/completions", "/completions"]);
  if (/\/v\d+[a-z0-9]*$/i.test(clean)) return { url: `${clean}/models` };
  return { url: `${clean}/v1/models` };
}

function hostOf(u: string): string {
  try { return new URL(u).hostname.toLowerCase(); } catch { return ""; }
}

function stripKnownSuffix(u: string, suffixes: string[]): string {
  for (const s of suffixes) {
    if (u.toLowerCase().endsWith(s)) return u.slice(0, -s.length);
  }
  return u;
}

/** 按上游类型构造鉴权头（对齐 new-api 的 buildFetchModelsHeaders） */
export function buildProbeHeaders(tpl: TemplateConfig, inst: InstanceConfig): Record<string, string> {
  const key = (inst.apiKey ?? "").trim();
  const h: Record<string, string> = { accept: "application/json" };

  if (tpl.type === "anthropic") {
    if (key) h["x-api-key"] = key;
    h["anthropic-version"] = (tpl as any).anthropicVersion ?? "2023-06-01";
    return h;
  }
  if (key) h["authorization"] = `Bearer ${key}`;
  return h;
}

/** 从各种信封里抽出模型 id（new-api 只认 {data:[]}，这里多兼容几种）
 *  cloudflare: /ai/models/search 返回的 id 是内部 UUID，可调用 slug 在 name（@cf/...） */
export function extractModelIds(data: any, providerType?: string): string[] {
  const raw = Array.isArray(data) ? data
    : Array.isArray(data?.data) ? data.data
    : Array.isArray(data?.models) ? data.models
    : Array.isArray(data?.result) ? data.result
    : Array.isArray(data?.data?.models) ? data.data.models : [];

  const ids: string[] = raw
    .map((m: any): string | null => {
      if (typeof m === "string") return m;
      // Cloudflare 的 id 是内部 UUID，只有 name 才是 @cf/... 可调用模型名
      const id = providerType === "cloudflare" ? m?.name : (m?.id ?? m?.name ?? m?.model ?? m?.model_name);
      return typeof id === "string" ? id : null;
    })
    .filter((x: string | null): x is string => typeof x === "string" && x.length > 0)
    // Gemini 返回 "models/gemini-2.5-flash"，去掉前缀
    .map((s: string) => s.replace(/^models\//, ""));

  return [...new Set(ids)].sort();
}

/** 错误信息脱敏：把 key 从上游返回内容里抹掉（new-api 的 sanitizeFetchModelsError） */
export function sanitizeError(text: string, key: string): string {
  let out = text;
  if (key && key.length >= 8) {
    out = out.split(key).join("***");
  }
  // 兜底：抹掉常见的 key 形状
  out = out.replace(/(sk-|oc_sk_|nvapi-)[A-Za-z0-9._-]{8,}/g, "$1***");
  return out.slice(0, 400);
}

/** 执行探测 */
export async function probeUpstream(
  tpl: TemplateConfig,
  inst: InstanceConfig,
  proxyUrl?: string,
  opts?: ProbeOpts,
): Promise<ProbeResult> {
  const { url, unsupported } = buildModelsUrl(tpl, inst);
  if (!url) return { ok: false, url: "", error: "该上游没有配置 endpoint", unsupported: true };
  if (unsupported) {
    return { ok: false, url, unsupported: true, error: "该上游不提供 /models 接口，需手工填写模型名" };
  }

  const headers = buildProbeHeaders(tpl, inst);
  const key = (inst.apiKey ?? "").trim();
  const t0 = performance.now();
  const elapsed = () => Math.round(performance.now() - t0);

  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15000);
    // 一律走 fetchVia：直连（含 ipFamily 钉扎）、ECH、http/socks5 代理都由它分流。
    // 以前直连分支走裸 fetch，面板里选的「本机直连 IPv6」被静默忽略。
    const resp = await fetchVia(url, { headers, signal: ac.signal }, proxyUrl || undefined, {
      ipFamily: opts?.ipFamily ?? "auto",
    });
    clearTimeout(timer);

    const text = await resp.text();
    if (!resp.ok) {
      return { ok: false, status: resp.status, url, error: sanitizeError(text, key) || `HTTP ${resp.status}`, elapsedMs: elapsed() };
    }

    let data: any;
    try { data = JSON.parse(text); } catch {
      return { ok: false, url, error: "上游返回的不是 JSON", elapsedMs: elapsed() };
    }
    const models = extractModelIds(data, tpl.type);
    if (models.length === 0) {
      return { ok: false, url, error: "上游返回 200 但模型列表为空（可能需要更高权限或该账号无可用模型）", elapsedMs: elapsed() };
    }
    return { ok: true, url, count: models.length, models, elapsedMs: elapsed() };
  } catch (e: any) {
    const msg = e?.name === "AbortError" ? "请求超时（15s）" : String(e?.message ?? e);
    return { ok: false, url, error: sanitizeError(msg, key), elapsedMs: elapsed() };
  }
}
