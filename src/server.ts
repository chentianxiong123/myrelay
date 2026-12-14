import { Router } from "./router.ts";
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { projectRoot, normalizeStatsConfig, loadConfig, resetConfigFromExample, isLocalProxy, normalizeLogLevel, normalizeCooldownRules } from "./config.ts";
import type { AppConfig } from "./config.ts";
import { clearLogsBefore, readLogByDate, getOverview, getProviderStats, getStatusBlocks, getInstanceStats, getStatsConfig, configureStats, configureLogLevel, getLogLevel, readLogTail, clearLogs, setSilentRecord, setLogPath, logSystem } from "./monitor.ts";
import { getVersion, getCommit } from "./version.ts";
import { checkUpgrade } from "./upgrade.ts";
import { probeUpstream } from "./probe.ts";
import { probeAlive } from "./net.ts";
import { claudeReqToChat, chatResToClaude, chatStreamToClaude } from "./protocols/claude.ts";
import { responsesReqToChat, chatResToResponses, chatStreamToResponses } from "./protocols/responses.ts";
import { runProviderAction } from "./providers/actions.ts";
import { getSearchProvider, searchProviderList, SEARCH_PROVIDERS } from "./search/index.ts";
import { handleMcp, type McpTool } from "./mcp.ts";
import { SEARCH_TOOL_CATALOG } from "./mcp-catalog.ts";

export function buildRouter(
  cfg: AppConfig,
  seedSticky?: Map<string, import("./gateway.ts").StickyEntry>,
  onBan?: (instanceId: string, ruleName: string) => void,
  onCooldown?: (instanceId: string, ruleName: string, cooldownMs: number) => void,
): Router {
  return new Router(cfg, seedSticky, onBan, onCooldown);
}

function json(status: number, obj: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", ...(headers ?? {}) },
  });
}

/**
 * 面板用的模型数：默认模板的模型会在 /v1/models 里出两份
 * （`opencodezen/big-pickle` + 裸 `big-pickle`），KPI 不该重复计数。
 * 裸名是带前缀名的别名，去重后按带前缀名的条目数算。
 */
export function countDistinctModels(models: { id: string; owned_by: string }[]): number {
  const seen = new Set<string>();
  for (const m of models) {
    const prefix = `${m.owned_by}/`;
    seen.add(m.id.startsWith(prefix) ? m.id : `${m.owned_by}/${m.id}`);
  }
  return seen.size;
}



/**
 * 解析 mihomo config.yaml 的 `listeners:` 块（行级，无 yaml 依赖）。
 * 兼容缩进块序列与非缩进（indentless）块序列两种风格。
 * 返回 [{ name, port, proxy }]，proxy = 该监听器固定的出站节点名。
 */
function parseMihomoListeners(text: string): { name: string; port: number; proxy: string }[] {
  const out: { name: string; port: number; proxy: string }[] = [];
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length && lines[i].trim() !== "listeners:") i++;
  if (i >= lines.length) return out;
  i++;
  const unq = (s: string) => (s.length >= 2 && ((s[0] === "'" && s[s.length - 1] === "'") || (s[0] === '"' && s[s.length - 1] === '"')) ? s.slice(1, -1) : s);
  let cur: { name: string; port: number; proxy: string } | null = null;
  for (; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t) continue;
    // 顶层新键（非 `-` 开头、无缩进）= listeners 块结束
    if (!/^\s/.test(line) && !t.startsWith("-") && /^[A-Za-z0-9_-]+:/.test(t)) {
      if (cur) { out.push(cur); cur = null; }
      break;
    }
    if (t.startsWith("- name:")) {
      if (cur) out.push(cur);
      cur = { name: unq(t.slice(7).trim()), port: 0, proxy: "" };
    } else if (cur && t.startsWith("port:")) {
      cur.port = parseInt(t.slice(5).trim(), 10) || 0;
    } else if (cur && t.startsWith("proxy:")) {
      cur.proxy = unq(t.slice(6).trim());
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * 池名清洗：机场节点名常含 emoji、空格、竖线、【】等，直接做配置键既脆弱又难看。
 * 保留字母数字、下划线、连字符与 CJK（≥0x2E80），其余折叠为 _；限长 48 字符。
 * 这样池名只依赖你手写的 listener 名（稳定），不再被节点名/机场改名牵动。
 */
function sanitizePoolName(s: string): string {
  let out = "";
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") || ch === "_" || ch === "-" || ch === " " || ch === "." || ch === "丨") out += ch;
    else if (code >= 0x2e80) out += ch;
    else out += "_";
  }
  out = out.replace(/^_+|_+$/g, "");
  // 折叠连续空格，但保留单词间的单个空格——池名要和 mihomo listener 名逐字一致
  out = out.replace(/ {2,}/g, " ");
  if (!out) out = "pool";
  if (out.length > 48) out = out.slice(0, 48);
  return out;
}

/**
 * Bun.serve 入口。上游响应体原样管道给下游，不做任何缓冲——SSE 才能实时流。
 */
export function createServer(cfg: AppConfig) {
  let liveCfg = cfg;
  // 启动时就应用日志等级：以前只在热重载/面板保存时才调用，
  // 导致启动瞬间及整个运行期都用模块默认值（warn），面板里的等级设置形同虚设。
  configureLogLevel(cfg.logLevel);
  configureStats(cfg.stats);

  /**
   * 命中永久隔离 → 写回 config.json（实例的 banned 标记）。
   * 持久化的理由：隔离是「这个出口永久不能用」的判断，重启后不该又把它放回池里。
   * 写文件用 try/catch 兜住：写失败也不能影响请求处理（内存态已隔离）。
   */
  const persistBan = (instanceId: string, ruleName: string): void => {
    try {
      const cfgPath = join(projectRoot(), "config.json");
      const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
      const inst = (raw.instances ?? []).find((i: any) => i.id === instanceId);
      if (!inst) return;
      inst.banned = true;
      inst.banRule = ruleName;
      writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
      logSystem("instance_banned", `instance=${instanceId} rule=${ruleName}`, "warn");
    } catch (e) {
      logSystem("instance_ban_persist_failed", `instance=${instanceId} error=${String(e).slice(0, 120)}`, "error");
    }
  };

  /** 冷却事件 → 系统日志：冷却规则链命中 / 默认退避，面板系统日志里能看到 */
  const logCooldown = (instanceId: string, ruleName: string, cooldownMs: number): void => {
    const secs = Math.round(cooldownMs / 1000);
    const hours = Math.round(cooldownMs / 3600000);
    const dur = hours >= 1 ? `${hours}小时` : `${secs}秒`;
    logSystem("instance_cooldown", `instance=${instanceId} rule=${ruleName} duration=${dur}`, "info");
  };

  let router = buildRouter(liveCfg, undefined, persistBan, logCooldown);

  /** 本站密钥集合：只支持一个 token，去空去重 */
  const gatewayKeysOf = (c: AppConfig): string[] => {
    const list = [(c.token ?? "").trim()].filter(Boolean);
    return [...new Set(list)];
  };
  let gatewayKeys = gatewayKeysOf(liveCfg);

  // ---- 面板登录会话（内存态；重启即失效需重登）----
  const panelSessions = new Set<string>();
  const panelAuthEnabled = () => liveCfg.panelLogin && !!liveCfg.panelPassword;
  const cookieValue = (req: Request, name: string): string => {
    const c = (req.headers.get("cookie") ?? "").split(";").map(s => s.trim());
    for (const part of c) {
      const i = part.indexOf("=");
      if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return "";
  };
  const panelAuthed = (req: Request): boolean =>
    !panelAuthEnabled() || panelSessions.has(cookieValue(req, "panel_session"));
  const setPanelCookie = (token: string | null): string =>
    token
      ? `panel_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`
      : `panel_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  const randToken = (): string =>
    [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, "0")).join("");

  /**
   * 热重载：读 config.json → 重建 Router + 应用 stats。
   * 适用于开关 provider、加/删实例、改模型等写 config 的操作。
   */
  const reloadRuntime = (): AppConfig => {
    const next = loadConfig();
    liveCfg = next;
    configureStats(next.stats);
    configureLogLevel(next.logLevel);
    // 热重载保留旧网关的会话绑定（sticky），避免 reload 后会话重选出口（身份漂移）
    const seedSticky = router?.gateway?.stickyMap;
    router = buildRouter(next, seedSticky, persistBan, logCooldown);
    gatewayKeys = gatewayKeysOf(next);
    logSystem("config_reload", `instances=${next.instances?.length ?? 0} templates=${Object.keys(next.templates ?? {}).length} rules=${next.cooldownRules?.length ?? 0}`, "info");
    return next;
  };

  /**
   * 自动感知：config.json 被外部改动（手改文件、别的进程）时，mtime 变了就热重载。
   * 否则面板会一直显示过期快照（比如文件里全关，界面还显示 23 个启用）。
   */
  let lastConfigMtime = 0;
  const configMtime = (): number => {
    try {
      return statSync(join(projectRoot(), "config.json")).mtimeMs;
    } catch {
      return 0;
    }
  };
  const syncConfigIfChanged = (): void => {
    const m = configMtime();
    if (m === 0 || m === lastConfigMtime) return;
    lastConfigMtime = m;
    try {
      reloadRuntime();
    } catch {
      // 配置写坏时保持旧配置运行，不要把服务打挂
    }
  };
  lastConfigMtime = configMtime();

  /**
   * 鉴权：空密钥 = 不鉴权（局域网放心用）。
   * 认两种头：Authorization: Bearer <key>（OpenAI 风格）和 x-api-key（Claude 风格）。
   * 面板与管理 API 不受限制，否则设了 key 就打不开面板了。
   */
  const authed = (req: Request, path: string): boolean => {
    if (gatewayKeys.length === 0) return true;              // 未设密钥 → 全放行
    if (!path.startsWith("/v1/")) return true;               // 面板 / 管理 API 放行
    const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    const xkey = (req.headers.get("x-api-key") ?? "").trim();
    return gatewayKeys.includes(bearer) || (xkey !== "" && gatewayKeys.includes(xkey));
  };

  /** 解析某个搜索实例的出口（命名池优先 → 内联 proxy；ipFamily/noProxy 同实例） */
  const searchEgressFor = (inst: any): { proxy: string; ipFamily?: "auto" | "ipv4" | "ipv6"; noProxy?: string } => {
    const pool = inst.proxyPool ? liveCfg.proxyPools?.[inst.proxyPool] : undefined;
    const usable = pool && pool.isActive !== false && pool.proxyUrl ? pool : undefined;
    return {
      proxy: usable?.proxyUrl ?? inst.proxy ?? "",
      ipFamily: inst.ipFamily,
      noProxy: inst.noProxy,
    };
  };

  /** 搜索实例的 API key：单 key 或 key 池轮询 */
  const searchKeyFor = (inst: any): string => {
    if (typeof inst.apiKey === "string" && inst.apiKey) return inst.apiKey;
    if (Array.isArray(inst.apiKeys) && inst.apiKeys.length) return String(router.gateway.pickKey(inst.id, inst.apiKeys) ?? "");
    return "";
  };

  /**
   * 聚合搜索主流程（/v1/search 与 MCP search 工具共用）：
   * provider = 供应商 id；实例（= 该供应商的连接）多出时按 gateway 加权选取，失败换下一个。
   */
  const runSearch = async (providerId: string, query: string, maxResults: number, searchType?: string, extraArgs?: Record<string, unknown>) => {
    const provider = getSearchProvider(providerId);
    if (!provider) return { status: 400, error: `unknown search provider: ${providerId}` };
    const pool = liveCfg.instances.filter(i => i.template === providerId && i.enabled === true);
    const usable = provider.noAuth ? pool : pool.filter(i => searchKeyFor(i) !== "");
    if (!usable.length) {
      return { status: 400, error: provider.noAuth
        ? `provider ${providerId} 没有启用的实例（面板「供应商」页添加）`
        : `provider ${providerId} 没有可用凭证（实例未配 API Key）` };
    }
    const session = `search:${providerId}`;
    const tried = new Set<string>();
    let lastErr = "";
    for (let attempt = 0; attempt < Math.min(usable.length, 3); attempt++) {
      const inst = router.gateway.select(session, usable.filter(i => !tried.has(i.id)));
      if (!inst) break;
      tried.add(inst.id);
      try {
        const out = await provider.search(query, maxResults, {
          egress: searchEgressFor(inst),
          apiKey: searchKeyFor(inst),
          extra: { ...(inst as unknown as Record<string, unknown>), ...(extraArgs ?? {}), ...(searchType ? { search_type: searchType } : {}) },
        });
        router.gateway.ok(inst.id);
        return { status: 200, provider: providerId, query, results: out.results, totalResults: out.totalResults, answer: out.answer ?? null, via: inst.id };
      } catch (e) {
        lastErr = String(e).slice(0, 200);
        router.gateway.fail(session, inst.id, undefined, liveCfg.instances, liveCfg.templates, lastErr);
      }
    }
    return { status: 502, error: `search failed: ${lastErr}` };
  };

  /**
   * MCP 工具：单工具 + 渐进式「先查用法，再搜索」（方案 4）。
   *
   * tools/list 只暴露一个 search 工具，描述里列出全部供应商名（模型用前就知道有哪些供应商）。
   * 第 1 次调用 search(provider="tavily")（无 query）→ 返回该供应商的完整 inputSchema、
   *   原生字段、额度说明——专属 schema 作为「工具返回值」按需进上下文，不常驻。
   * 第 2 次调用 search(provider="tavily", query=..., 专属参数) → 真正搜索。
   * 两步都用同一个工具，靠 query 有无区分「查用法」和「搜索」，没有第二个中间工具。
   */
  const mcpTools = (): McpTool[] => [{
    name: "search",
    description: "Web 搜索。供应商: " + Object.keys(SEARCH_PROVIDERS).join(", ")
      + "。用法：先 search(provider=供应商名) 查该供应商的完整参数 schema 与免费额度，再 search(provider=供应商名, query=搜索词, ...参数) 执行搜索。",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", description: "供应商 id（见描述列表）。不传 query 时=查询该供应商用法" },
        query: { type: "string", description: "搜索词（省略则只查用法，不搜索）" },
        max_results: { type: "number", description: "结果数 1-10，默认 5" },
      },
      required: ["provider"],
    },
    async call(args) {
      const provider = String(args.provider ?? "").trim();
      if (!provider) throw new Error("provider is required（可用：" + Object.keys(SEARCH_PROVIDERS).join(", ") + "）");
      const entry = SEARCH_TOOL_CATALOG.find(e => e.name === `search_${provider}`);
      if (!entry) throw new Error(`unknown provider: ${provider}（可用：${Object.keys(SEARCH_PROVIDERS).join(", ")}）`);

      // 无 query → 第一阶段：返回该供应商的完整用法（schema 按需进上下文，不常驻）
      const query = String(args.query ?? "").trim();
      if (!query) {
        return {
          mode: "schema",
          provider,
          description: entry.detail.description,
          inputSchema: entry.detail.inputSchema,
          nativeFields: entry.detail.nativeFields,
          quota: entry.detail.quota,
          keyUrl: entry.detail.keyUrl,
          noAuth: entry.detail.noAuth,
          hint: "请用以上 inputSchema 的参数（含 query）再次调用 search 执行搜索。",
        };
      }

      // 有 query → 第二阶段：真正搜索，专属参数透传给 provider
      const maxResults = Math.max(1, Math.min(10, Number(args.max_results ?? 5) || 5));
      const extra: Record<string, unknown> = {};
      for (const k of ["search_type", "include_answer", "search_depth", "include_domains", "exclude_domains", "topic", "type", "category", "instances", "objective", "search_queries"]) {
        if (args[k] !== undefined) extra[k] = args[k];
      }
      const r = await runSearch(provider, query, maxResults, undefined, extra);
      if (r.status !== 200) throw new Error(r.error ?? `search failed: ${r.status}`);
      return { mode: "results", provider: r.provider, query, results: r.results, totalResults: r.totalResults, answer: r.answer ?? null, via: r.via };
    },
  }];

  logSystem("startup", `myrelay started, port=${cfg.port ?? 8787}, instances=${cfg.instances?.length ?? 0}, pools=${Object.keys(cfg.proxyPools ?? {}).length}`);
  const server = Bun.serve({
    hostname: liveCfg.bind,
    port: liveCfg.port,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      // 外部改了 config.json 就热重载，保证面板看到的是最新配置
      syncConfigIfChanged();

      if (!authed(req, path)) return json(401, { error: { message: "invalid api key", type: "invalid_request_error" } });

      // 面板登录：开启时，管理 API（/api/*）需先登录；登录/会话探测端点放行
      if (path.startsWith("/api/") && !["/api/login", "/api/session"].includes(path) && !panelAuthed(req)) {
        return json(401, { error: "panel_login_required" });
      }

      // ---- 管理面板静态页（web/dist）----
      if (req.method === "GET" && (path === "/" || path === "/panel" || path.startsWith("/assets/"))) {
        const dist = join(projectRoot(), "web", "dist");
        const rel = path === "/" || path === "/panel" ? "index.html" : path.slice(1);
        const file = join(dist, rel);
        // 防目录穿越
        if (!file.startsWith(dist) || !existsSync(file)) return json(404, { error: "not found" });
        const mime: Record<string, string> = {
          ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json",
        };
        return new Response(readFileSync(file), { headers: { "content-type": mime[extname(file)] ?? "application/octet-stream" } });
      }

      if (req.method === "GET") {
        if (path.startsWith("/v1/models")) {
          return json(200, { object: "list", data: router.modelList() });
        }
        if (path === "/health" || path === "/__health") {
          return json(200, { status: "ok", templates: [...router.templates.keys()], instances: liveCfg.instances.length });
        }
        // ---- 面板 API（cpa 式实时监控：概览 + 趋势 + 实例红绿）----
        if (path === "/api/stats/summary") return json(200, getOverview());
        if (path === "/api/stats/blocks") {
          // 块数与粒度来自 config.json 的 stats，前端标题不再写死
          return json(200, { blocks: getStatusBlocks(), ...getStatsConfig() });
        }
        if (path === "/api/stats/providers") {
          // 请求数来自 monitor；状态来自 Gateway 真实实例健康（不是错误率推算）
          const stats = getProviderStats();
          const gw = router.status();
          const byTemplate = new Map<string, { cooling: number; failed: number; total: number }>();
          for (const inst of liveCfg.instances) {
            const s = byTemplate.get(inst.template) ?? { cooling: 0, failed: 0, total: 0 };
            s.total++;
            const h = gw.health[inst.id];
            if (h && h.cooldownLeftMs > 0) s.cooling++;
            if (h && h.fails > 0) s.failed++;
            byTemplate.set(inst.template, s);
          }
          const out = stats.map(p => {
            const h = byTemplate.get(p.name);
            let status: "healthy" | "cooldown" | "error" = "healthy";
            if (h) {
              if (h.cooling === h.total && h.total > 0) status = "error";
              else if (h.cooling > 0 || h.failed > 0) status = "cooldown";
            }
            return { ...p, status };
          });
          return json(200, out);
        }
        if (path === "/api/gateway/key") {
          // 当前唯一密钥，供面板反复查看/复制
          return json(200, {
            ok: true,
            token: liveCfg.token,
            enabled: gatewayKeys.length > 0,
            note: liveCfg.token ? "本站已启用密钥" : "当前未启用鉴权",
          });
        }
        if (path === "/api/config") {
          // 搜索供应商合成模板：源码注册（不进 config.templates，不参与模型路由），
          // 实例按 template=供应商 id 挂在这些"模板"下 → 面板按供应商布局展示。
          const searchTemplates = searchProviderList().map(p => {
            const fields: any[] = [];
            if (!p.noAuth) fields.push({ key: "apiKey", label: "API Key", type: "password", secret: true, required: true, help: p.keyUrl ? `去 ${p.keyUrl} 申请` : "" });
            else if (p.optionalKey) fields.push({ key: "apiKey", label: "API Key（可选，提额）", type: "password", secret: true, required: false, help: p.keyUrl ? `去 ${p.keyUrl} 申请（不填走匿名免费层）` : "" });
            if (p.id === "google-pse") fields.push({ key: "cx", label: "搜索引擎 ID (cx)", type: "text", required: true, help: "Programmable Search Engine 的引擎 ID" });
            if (p.id === "searxng") fields.push({ key: "instances", label: "实例清单（逗号分隔，留空用默认）", type: "list", required: false, help: "覆盖默认公共 SearXNG 实例列表" });
            return { name: p.id, type: "search", upstream: "", models: [], fields, keyUrl: p.keyUrl ?? "", noKeyRequired: !!p.noAuth, actions: [], help: p.help ?? "" };
          });
          const templates = [
            ...Object.entries(liveCfg.templates).map(([name, t]) => ({
              name, type: t.type, upstream: t.upstream ?? "", models: t.models ?? [],
              fields: t.fields ?? [{ key: "apiKey", label: "API 密钥", required: false, secret: true }],
              keyUrl: t.keyUrl ?? "",
              noKeyRequired: t.noKeyRequired ?? false,
              // 成长中心动作声明（签到/积分/额度/任务领奖）→ 面板据此渲染按钮
              actions: t.actions ?? [],
            })),
            ...searchTemplates,
          ];
          const gatewayAuth = { enabled: gatewayKeys.length > 0, keyCount: gatewayKeys.length };
          const gw = router.status();
          const instStats = new Map(getInstanceStats().map(s => [s.id, s]));
          const instances = liveCfg.instances.map(i => ({
            ...i,
            enabled: i.enabled === true,
            apiKey: i.apiKey ?? "",
            templateModels: liveCfg.templates[i.template]?.models ?? [],
            health: gw.health[i.id] ?? null,
            stats: instStats.get(i.id) ?? { success: 0, failure: 0, total: 0, error_rate: 0, status: "idle" },
          }));
          // 模型页：按实例分组，每个实例有自己的模型开关（颗粒度在实例级）
          const perInstance = liveCfg.instances.map(i => {
            const tplModels = liveCfg.templates[i.template]?.models ?? [];
            const disabled = i.disabledModels ?? [];
            return {
              instanceId: i.id,
              instanceName: i.name || i.id,
              template: i.template,
              models: tplModels.map(id => ({ id, enabled: !disabled.includes(id) })),
            };
          });
          return json(200, {
            templates, instances,
            gatewayAuth,
            settings: {
              bind: liveCfg.bind,
              port: liveCfg.port,
              strategy: liveCfg.strategy,
              cooldownMs: liveCfg.cooldownMs,
              quotaCooldownMs: liveCfg.quotaCooldownMs ?? 300000,
              cooldownStrategy: liveCfg.cooldownStrategy,
              cooldownMaxMs: liveCfg.cooldownMaxMs ?? 1800000,
              cooldownRules: liveCfg.cooldownRules ?? [],
              sticky: liveCfg.sticky,
              stats: getStatsConfig(),
            },
            testPrompt: liveCfg.testPrompt ?? "",
            models: router.modelList(),       // /v1/models（含默认模板的裸名别名）
            modelCount: countDistinctModels(router.modelList()),
            perInstance,                      // 面板用：逐实例模型开关
            stickyCount: Object.keys(gw.sticky).length,
            loadedAt: new Date().toISOString(), // 配置快照时间，面板用来判断数据新鲜度
          });
        }
        if (path === "/api/proxy-pools") {
          const pools = liveCfg.proxyPools ?? {};
          const usage: Record<string, number> = {};
          for (const i of liveCfg.instances) {
            if (i.proxyPool && i.proxyPool !== "__none__") usage[i.proxyPool] = (usage[i.proxyPool] ?? 0) + 1;
          }
          return json(200, {
            pools: Object.fromEntries(Object.entries(pools).map(([name, p]) => [name, {
              proxyUrl: p?.proxyUrl ?? "",
              type: p?.type === "socks5" ? "socks5" : "http",
              isActive: p?.isActive !== false,
              noProxy: p?.noProxy ?? "",
              bound: usage[name] ?? 0,
            }])),
          });
        }
        if (path === "/api/proxy-pool/sync-mihomo") {
          try {
            const raw = JSON.parse(readFileSync(join(projectRoot(), "config.json"), "utf8"));
            const s = raw["mihomoSync"] ?? {};
            return json(200, { mode: s.mode ?? "file", path: s.path ?? "/etc/mihomo/config.yaml", url: s.url ?? "", controller: s.controller ?? "", secret: s.secret ? "******" : "", host: s.host ?? "127.0.0.1", prefix: s.prefix ?? "", overwrite: s.overwrite === true });
          } catch { return json(200, { mode: "file", path: "/etc/mihomo/config.yaml", url: "", controller: "", secret: "", host: "127.0.0.1", prefix: "", overwrite: false }); }
        }
        if (path === "/api/logs") {
          const fileParam = url.searchParams.get("file") || "requests";
          const file: "requests" | "system" = fileParam === "system" ? "system" : "requests";
          const lines = Math.min(2000, Math.max(1, Number(url.searchParams.get("lines") ?? 200)));
          const startDate = url.searchParams.get("start");
          const endDate = url.searchParams.get("end");
          if (startDate || endDate) { // /^\d{4}-\d{2}-\d{2}$/.test(date)) {
            const startMs = startDate ? Date.parse(startDate + "T00:00:00.000Z") : 0;
            const endMs = endDate ? Date.parse(endDate + "T23:59:59.999Z") : Date.now();
            const filtered = readLogByDate(file, startMs, endMs);
            return json(200, { file: `logs/${file}.log`, lines: filtered, truncated: false, level: getLogLevel() });
          }
          return json(200, { ...readLogTail(file, lines), level: getLogLevel() });
        }
        if (path === "/api/session") {
          return json(200, { loginEnabled: panelAuthEnabled(), authed: panelAuthed(req) });
        }
        if (path === "/api/system") {
          const mem = process.memoryUsage();
          const os = await import("node:os");
          const { existsSync } = await import("node:fs");
          const echInstalled = existsSync(process.env.ECH_CURL_PATH ?? "/usr/local/bin/curl-ech");
          return json(200, {
            pid: process.pid,
            platform: process.platform,
            arch: process.arch,
            nodeVersion: process.version,
            bunVersion: typeof Bun !== "undefined" ? Bun.version : "",
            uptime: Math.round(process.uptime()),
            heapUsed: mem.heapUsed,
            heapTotal: mem.heapTotal,
            rss: mem.rss,
            echInstalled,
            external: mem.external,
            totalMem: os.totalmem(),
            freeMem: os.freemem(),
            loadAvg: os.loadavg(),
            cpuCount: os.cpus().length,
            hostname: os.hostname(),
          });
        }
        if (path === "/api/version") {
          return json(200, { version: getVersion(), commit: getCommit(), autoCheck: liveCfg.autoCheckUpgrade });
        }
        if (path === "/api/upgrade/check") {
          return json(200, await checkUpgrade(liveCfg.autoCheckUpgrade));
        }
        if (path === "/api/test-prompt") {
          return json(200, { prompt: liveCfg.testPrompt ?? "" });
        }
        return json(404, { error: "not found" });
      }

      if (req.method === "POST" && path === "/api/logs/clear") {
        // kind 决定清哪个文件：以前不传 kind，固定清 requests.log，
        // 面板选「系统日志」时点清空 → 请求日志被清、系统日志纹丝不动
        let body: any;
        try { body = await req.json(); } catch { body = {}; }
        const kind = body?.kind === "system" ? "system" : body?.kind === "requests" ? "requests" : undefined;
        return json(200, clearLogs(kind));
      }
      if (req.method === "POST" && path === "/api/logs/clear-before") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const hours = Number(body.hours);
        if (!hours || hours <= 0) return json(400, { error: "hours must be positive number" });
        const beforeMs = Date.now() - hours * 3600000;
        // kind 必须透传：以前没传 → 走 else 分支把 requests + system 一起清了
        const kind = body.kind === "system" ? "system" : body.kind === "requests" ? "requests" : undefined;
        const result = clearLogsBefore(beforeMs, kind);
        return json(200, { ok: true, ...result });
      }
      if (req.method === "POST" && path === "/api/config/log-level") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const level = normalizeLogLevel(body.level);
        try {
          const cfgPath = join(projectRoot(), "config.json");
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          raw.logLevel = level;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          configureLogLevel(level);
          liveCfg = { ...liveCfg, logLevel: level };
          return json(200, { ok: true, level });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }
      if (req.method === "GET" && path === "/api/config/bind") {
        try {
          const cfgPath = join(projectRoot(), "config.json");
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          return json(200, { ok: true, bind: raw.bind || "0.0.0.0", port: raw.port || 8787 });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }
      if (req.method === "POST" && path === "/api/config/bind") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const bind = String(body.bind || "0.0.0.0").trim();
        const port = Number(body.port || 8787);
        if (!bind) return json(400, { error: "bind cannot be empty" });
        if (port < 1 || port > 65535) return json(400, { error: "port must be 1-65535" });
        try {
          const cfgPath = join(projectRoot(), "config.json");
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          raw.bind = bind;
          raw.port = port;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          return json(200, { ok: true, bind, port, note: "重启服务后生效" });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }
      if (req.method === "GET" && path === "/api/config/log-path") {
        try {
          const cfgPath = join(projectRoot(), "config.json");
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          return json(200, { ok: true, path: raw.logPath || "logs" });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }
      if (req.method === "POST" && path === "/api/config/log-path") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const newPath = String(body.path || "logs").trim();
        if (!newPath) return json(400, { error: "path cannot be empty" });
        try {
          const cfgPath = join(projectRoot(), "config.json");
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          raw.logPath = newPath;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          setLogPath(newPath);
          return json(200, { ok: true, path: newPath });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }
      if (req.method === "POST" && path === "/api/template/cooldown") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const tplName = String(body.template ?? "").trim();
        if (!tplName) return json(400, { error: "template name required" });
        try {
          const cfgPath = join(projectRoot(), "config.json");
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          raw.templates = raw.templates ?? {};
          if (!raw.templates[tplName]) return json(404, { error: "template not found: " + tplName });
          if (body.cooldownMs !== undefined) raw.templates[tplName].cooldownMs = +body.cooldownMs;
          if (body.quotaCooldownMs !== undefined) raw.templates[tplName].quotaCooldownMs = +body.quotaCooldownMs;
          if (body.cooldownStrategy !== undefined) raw.templates[tplName].cooldownStrategy = body.cooldownStrategy;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
          return json(200, { ok: true });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }
      if (req.method === "POST" && path === "/api/config/cooldown") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        try {
          const cfgPath = join(projectRoot(), "config.json");
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          if (body.cooldownMs !== undefined) { raw.cooldownMs = +body.cooldownMs; liveCfg = { ...liveCfg, cooldownMs: +body.cooldownMs }; }
          if (body.quotaCooldownMs !== undefined) { raw.quotaCooldownMs = +body.quotaCooldownMs; liveCfg = { ...liveCfg, quotaCooldownMs: +body.quotaCooldownMs }; }
          if (body.cooldownStrategy !== undefined) { raw.cooldownStrategy = body.cooldownStrategy; liveCfg = { ...liveCfg, cooldownStrategy: body.cooldownStrategy }; }
          if (body.cooldownMaxMs !== undefined) { raw.cooldownMaxMs = +body.cooldownMaxMs; liveCfg = { ...liveCfg, cooldownMaxMs: +body.cooldownMaxMs }; }
          if (body.cooldownRules !== undefined) {
            raw.cooldownRules = body.cooldownRules;
            liveCfg = { ...liveCfg, cooldownRules: normalizeCooldownRules(body.cooldownRules) };
          }
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          // 热更新网关
          reloadRuntime();
          return json(200, { ok: true });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }
      if (req.method === "POST" && path === "/api/instance/unban") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const instanceId = String(body.instanceId ?? "").trim();
        if (!instanceId) return json(400, { error: "instanceId required" });
        try {
          const cfgPath = join(projectRoot(), "config.json");
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const inst = (raw.instances ?? []).find((i: any) => i.id === instanceId);
          if (!inst) return json(404, { error: "instance not found: " + instanceId });
          inst.banned = false;
          delete inst.banRule;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          // 清内存态（reloadRuntime 会重建网关，隔离状态已从配置清除）
          router.gateway.unban(instanceId);
          logSystem("instance_unbanned", `instance=${instanceId}`, "info");
          reloadRuntime();
          return json(200, { ok: true });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }
      if (req.method === "POST" && path === "/api/proxy/test") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const { testProxy } = await import("./net.ts");
        const raw = String(body.proxyUrl ?? "").trim();
        const url = isLocalProxy(raw) ? "" : raw;   // 「本机」= 直连探针
        const r = await testProxy(url, body.ipFamily ?? "auto");
        return json(200, r);
      }

      // 池级操作（参考 9router 的 proxy-pool 模型）：save / import / delete / test。
      // 一个池 = 一条出口代理连接串。delete 时若被实例引用则 409 拒删（不静默回退）。
      if (req.method === "POST" && path === "/api/proxy-pool/test-all") {
        const cfgPath = join(projectRoot(), "config.json");
        let raw: any;
        try { raw = JSON.parse(readFileSync(cfgPath, "utf8")); } catch { return json(500, { error: "config unreadable" }); }
        const pools: Record<string, { proxyUrl: string }> = raw.proxyPools ?? {};
        const names = Object.keys(pools);
        // 串行探测：避免 27 个池并发把出口带宽打满，也避免互相干扰测出不准的延迟
        const results: Record<string, { ok: boolean; latencyMs?: number; error?: string }> = {};
        for (const n of names) {
          const url = isLocalProxy(String(pools[n].proxyUrl ?? "")) ? "" : String(pools[n].proxyUrl ?? "").trim();
          results[n] = await probeAlive(url);
        }
        const okCount = names.filter(n => results[n].ok).length;
        return json(200, { ok: true, total: names.length, reachable: okCount, results });
      }

      if (req.method === "POST" && ["/api/proxy-pool/save", "/api/proxy-pool/import", "/api/proxy-pool/delete", "/api/proxy-pool/test"].includes(path)) {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");

        // 测试：走该代理探测出口，返回延迟（「本机」= 直连探针）
        if (path === "/api/proxy-pool/test") {
          const { testProxy } = await import("./net.ts");
          const raw = String(body.proxyUrl ?? "").trim();
          const url = isLocalProxy(raw) ? "" : raw;
          const r = await testProxy(url, body.ipFamily ?? "auto");
          return json(200, r);
        }

        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          raw.proxyPools = raw.proxyPools ?? {};
          const name = String(body.name ?? "").trim();
          if (!name) return json(400, { error: "pool name required" });
          const normUrl = (u: any) => String(u ?? "").trim();

          if (path === "/api/proxy-pool/delete") {
      logSystem("pool_delete", `pool=${body.name ?? "unknown"}`);
            const bound = (raw.instances ?? []).filter((i: any) => i?.proxyPool === name).length;
            if (bound > 0) return json(409, { error: "pool in use", bound, hint: `还有 ${bound} 个实例在用「${name}」，先改掉它们再删` });
            delete raw.proxyPools[name];
          } else if (path === "/api/proxy-pool/save") {
      logSystem("pool_save", `pool=${body.name ?? "unknown"}`);
            const proxyUrl = normUrl(body.proxyUrl);
            if (!proxyUrl) return json(400, { error: "proxy url required" });
            raw.proxyPools[name] = {
              proxyUrl,
              type: String(body.type ?? "") === "socks5" ? "socks5" : "http",
              isActive: body.isActive === undefined ? true : body.isActive === true,
                            noProxy: normUrl(body.noProxy),
            };
          } else if (path === "/api/proxy-pool/import") {
            // 批量导入：每行一个代理 → 各自生成一个池（<name>-1, <name>-2, …）
            const { parseProxyBatch } = await import("./net.ts");
            const scheme = String(body.scheme ?? "http");
            const lines = parseProxyBatch(String(body.text ?? ""), scheme);
            if (!lines.length) return json(400, { error: "no proxies" });
            let created = 0;
            lines.forEach((u, idx) => {
              const pname = lines.length === 1 ? name : `${name}-${idx + 1}`;
              if (raw.proxyPools[pname]) return;
              raw.proxyPools[pname] = {
                proxyUrl: u,
                type: /^socks5:\/\//i.test(u) ? "socks5" : "http",
                isActive: true,
                noProxy: "",
              };
              created++;
            });
            writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
            reloadRuntime();
            return json(200, { ok: true, name, created, total: lines.length });
          }
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
          return json(200, { ok: true, name });
        } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
      }

      // 把某个池应用到所选模板的实例（面板 UI 操作，不用逐实例改配置）
      if (req.method === "POST" && path === "/api/proxy-pool/apply") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          raw.proxyPools = raw.proxyPools ?? {};
          const pool = String(body.pool ?? "").trim();
          if (!pool || !raw.proxyPools[pool]) return json(400, { error: "pool not found" });
          const wanted = new Set(
            (Array.isArray(body.templates) ? body.templates : []).map((t: any) => String(t).trim()).filter(Boolean),
          );
          const instances = Array.isArray(raw.instances) ? raw.instances : [];
          let applied = 0;
          for (const inst of instances) {
            if (wanted.has(String(inst?.template ?? ""))) { inst.proxyPool = pool; applied++; }
          }
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
          return json(200, { ok: true, pool, applied });
        } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
      }


      // 同步 mihomo → 代理池。来源（可配置、不写死）：
      //   mode=file   本地/任意路径的 config.yaml（path 可填，默认 /etc/mihomo/config.yaml）
      //   mode=url    HTTP(S) 拉取 config.yaml（url 可填）
      //   （mode=api 已废弃：它把 /proxies 的节点全部指向 mixed-port，无法表达「固定端口=固定出口」，
      //     会覆盖已有固定端口池导致出口 IP 乱窜，故直接拒绝，提示用 file 模式。）
      // 配置保存在 config.json 的 mihomoSync 段（secret 随配置存，不回显给前端）。
      // 池名 = sanitizePoolName(listener.proxy || listener.name)，URL = http://<host>:<listener.port>。
      // host 默认 127.0.0.1，可配（mihomo 不在本机时用它的 LAN IP）。
      // overwrite 默认 false：已存在的池保留不动，避免一次同步毁掉固定端口池。
      if (req.method === "POST" && path === "/api/proxy-pool/sync-mihomo") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        logSystem("mihomo_sync", `mode=${body.mode ?? "unknown"}`);
        const cfgPath = join(projectRoot(), "config.json");
        const SYNC_KEY = "mihomoSync";
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const saved = raw[SYNC_KEY] ?? {};
          const pick = (k: string, d: string) => {
            const v = body[k];
            if (v === undefined || v === null) return String(saved[k] ?? d);
            return String(v).trim() || d;
          };
          const syncCfg = {
            mode: pick("mode", "file"),
            path: pick("path", "/etc/mihomo/config.yaml"),
            url: pick("url", ""),
            controller: pick("controller", "127.0.0.1:9090"),
            secret: pick("secret", ""),
            host: pick("host", "127.0.0.1"),
            prefix: pick("prefix", ""),
            overwrite: body.overwrite !== undefined ? !!body.overwrite : false,
          };
          if (syncCfg.mode === "api") return json(400, { error: "api 模式已废弃：它把所有出口指向 mixed-port，无法固定端口；请用 file 模式（读 config.yaml 的 listeners）" });
          if (!['file', 'url'].includes(syncCfg.mode)) return json(400, { error: "mode must be file | url" });
          
          let listeners: { name: string; port: number; proxy: string }[] = [];
          
          if (syncCfg.mode === "file") {
            if (!existsSync(syncCfg.path)) return json(400, { error: `文件不存在: ${syncCfg.path}` });
            const ext = extname(syncCfg.path).toLowerCase();
            if (ext !== ".yaml" && ext !== ".yml") return json(400, { error: "只支持 .yaml/.yml 配置" });
            const st = statSync(syncCfg.path);
            if (st.size > 4 * 1024 * 1024) return json(400, { error: "配置文件过大（>4MB）" });
            listeners = parseMihomoListeners(readFileSync(syncCfg.path, "utf8"));
          } else if (syncCfg.mode === "url") {
            if (!syncCfg.url) return json(400, { error: "url required when mode=url" });
            const r = await fetch(syncCfg.url, { headers: { "user-agent": "myrelay/1.0" } });
            if (!r.ok) return json(502, { error: `fetch config failed: HTTP ${r.status}` });
            const text = await r.text();
            if (text.length > 4 * 1024 * 1024) return json(400, { error: "远程配置过大（>4MB）" });
            listeners = parseMihomoListeners(text);
          }
          
          if (!listeners.length) return json(400, { error: "no listeners/proxies found", mode: syncCfg.mode });

          const host = String(syncCfg.host ?? "127.0.0.1").trim();
          if (!host || host.includes("/") || host.includes(" ") || host.includes(":")) return json(400, { error: "host 只能是 IP 或主机名（不含端口/路径）" });

          raw.proxyPools = raw.proxyPools ?? {};
          let created = 0, updated = 0, unchanged = 0;
          for (const l of listeners) {
            const nodeName = String(l.proxy ?? "").trim() || String(l.name ?? "").trim();
            if (!nodeName || !l.port) continue;
            const pname = sanitizePoolName(syncCfg.prefix ? `${syncCfg.prefix}${nodeName}` : nodeName);
            const proxyUrl = `http://${host}:${l.port}`;
            const pool = { proxyUrl, type: "http", isActive: true, noProxy: "" };
            const old = raw.proxyPools[pname];
            if (old && !syncCfg.overwrite) { unchanged++; continue; }
            if (old) { updated++; Object.assign(old, pool); }
            else { created++; raw.proxyPools[pname] = pool; }
          }
          
          raw[SYNC_KEY] = syncCfg;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
          return json(200, { ok: true, created, updated, unchanged, total: listeners.length, pools: Object.keys(raw.proxyPools).length, mode: syncCfg.mode });
        } catch (e) { return json(500, { error: String(e).slice(0, 160) }); }
      }
      if (req.method === "POST" && path === "/api/models/probe") {
        // 上游模型探测：每个上游的 /models 路径规则不同，见 src/probe.ts
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const instId = String(body.instanceId ?? "");
        const inst = liveCfg.instances.find(i => i.id === instId);
        if (!inst) return json(404, { error: `unknown instance: ${instId}` });
        const tpl = liveCfg.templates[inst.template];
        if (!tpl) return json(404, { error: `unknown template: ${inst.template}` });

        // 支持面板里未保存的临时凭据（先探测再保存）
        const probeInst = body.apiKey !== undefined || body.accountId !== undefined
          ? { ...inst, ...(body.apiKey !== undefined ? { apiKey: String(body.apiKey) } : {}),
                       ...(body.accountId !== undefined ? { accountId: String(body.accountId) } : {}) }
          : inst;

        const proxyUrl = body.proxyUrl ? String(body.proxyUrl) : undefined;
        return json(200, await probeUpstream(tpl, probeInst, proxyUrl));
      }

      if (req.method === "POST" && path === "/api/models/probe-all") {
        // 批量探测模板下所有实例：串行执行，避免并发打满上游/出口带宽
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const tplFilter = String(body.template ?? "").trim();
        const targets = liveCfg.instances.filter(i => !tplFilter || i.template === tplFilter);
        if (!targets.length) return json(200, { ok: true, total: 0, reachable: 0, results: {} });
        const pools = liveCfg.proxyPools ?? {};
        const results: Record<string, { ok: boolean; url: string; count?: number; error?: string; status?: number; unsupported?: boolean }> = {};
        // 手动点「一键测试」才跑。并发 4 路，但每个请求前随机等 200~1500ms，
        // 避免所有请求同一时刻齐发把上游打挂。失败就是失败，不重试、不掩盖。
        const CONCURRENCY = 4;
        const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
        let cursor = 0;
        const worker = async () => {
          while (cursor < targets.length) {
            const inst = targets[cursor++];
            const tpl = liveCfg.templates[inst.template];
            if (!tpl) { results[inst.id] = { ok: false, url: "", error: `未知模板：${inst.template}` }; continue; }
            // 出口：命名代理池优先，其次内联代理串，空 = 直连
            const poolUrl = inst.proxyPool ? pools[inst.proxyPool]?.proxyUrl : undefined;
            const proxyUrl = poolUrl || inst.proxies?.[0]?.trim() || undefined;
            await sleep(200 + Math.floor(Math.random() * 1300));
            const r = await probeUpstream(tpl, inst, proxyUrl);
            // 批量只要「通不通 + 模型数」，不带完整模型清单（响应体小得多）
            results[inst.id] = { ok: r.ok, url: r.url, count: r.count, error: r.error, status: r.status, unsupported: r.unsupported };
          }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));
        const reachable = targets.filter(i => results[i.id]?.ok).length;
        return json(200, { ok: true, total: targets.length, reachable, results });
      }
      if (path === "/api/test-prompt" && req.method === "POST") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        if (typeof body.prompt !== "string") return json(400, { error: "prompt must be a string" });
        try {
          const cfgPath = join(projectRoot(), "config.json");
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          raw.testPrompt = body.prompt;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
          return json(200, { ok: true, prompt: raw.testPrompt, note: "已热重载生效" });
        } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
      }

      // 面板「测试模型」：走真实转发链路，但不记 stats、不触发冷却（silent）
      // body: { instanceId, model, prompt, maxTokens? }
      if (req.method === "POST" && path === "/api/models/test") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const instId = String(body.instanceId ?? "");
        const inst = liveCfg.instances.find(i => i.id === instId);
        if (!inst) return json(404, { error: `unknown instance: ${instId}` });
        const tpl = router.templates.get(inst.template);
        if (!tpl) return json(404, { error: `unknown template: ${inst.template}` });
        const bare = String(body.model ?? "").replace(/^[^/]+\//, "");
        if (!bare) return json(400, { error: "model required" });
        const prompt = typeof body.prompt === "string" ? body.prompt : "Reply with OK";
        const maxTokens = Math.min(1024, Math.max(1, Number(body.maxTokens) || 64));
        const full = `${inst.template}/${bare}`;
        const resolved = { template: tpl, instance: inst, model: bare, publicId: full };
        const t0 = performance.now();
        try {
          setSilentRecord(true);
          let result;
          try {
            result = await router.chat(resolved, {
              model: bare,
              messages: [{ role: "user", content: prompt }],
              max_tokens: maxTokens,
              stream: false,
            }, undefined, undefined, { silent: true });
          } finally { setSilentRecord(false); }
          const elapsedMs = Math.round(performance.now() - t0);
          let text = "";
          if (result.body) {
            try { text = await new Response(result.body).text(); } catch { text = ""; }
          }
          let content = "";
          let error = "";
          // 有些上游忽略 stream:false，仍返回 SSE —— 逐 data: 行解析，拼出正文
          if (text.includes("data:")) {
            for (const line of text.split("\n")) {
              const t = line.trim();
              if (!t.startsWith("data:")) continue;
              const raw = t.slice(5).trim();
              if (raw === "[DONE]") break;
              try {
                const d = JSON.parse(raw);
                if (d.error) { error = typeof d.error === "string" ? d.error : (d.error.message ?? JSON.stringify(d.error)); continue; }
                const piece = d.choices?.[0]?.delta?.content ?? d.choices?.[0]?.message?.content ?? d.choices?.[0]?.text ?? "";
                if (piece) content += piece;
              } catch { /* 非 JSON data 行忽略 */ }
            }
          } else {
            try {
              const data = JSON.parse(text);
              if (data.error) error = typeof data.error === "string" ? data.error : (data.error.message ?? JSON.stringify(data.error));
              else content = data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? text;
            } catch { content = text; }
          }
          return json(200, { ok: result.status === 200 && !error, status: result.status, elapsedMs, model: full, instanceId: inst.id, content: String(content).slice(0, 4000), error: String(error).slice(0, 1000) });
        } catch (e) {
          return json(200, { ok: false, status: 0, elapsedMs: Math.round(performance.now() - t0), model: full, instanceId: inst.id, content: "", error: String(e).slice(0, 300) });
        }
      }

      if (req.method === "POST" && path === "/api/gateway/key") {
        // 设置/生成本站密钥。body: { action: "generate" | "set" | "clear", token?: string }
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const action = String(body.action ?? "set");
          if (action === "generate") {
            // 生成 sk-myrelay-<32 hex>
            const key = `sk-myrelay-${[...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("")}`;
            raw.token = key;
            delete raw.tokens;
            writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
            reloadRuntime();
            return json(200, { ok: true, token: key, note: "已热重载生效" });
          }
          if (action === "clear") {
            raw.token = "";
            delete raw.tokens;
            writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
            reloadRuntime();
            return json(200, { ok: true, token: "", note: "已关闭鉴权，已热重载生效" });
          }
          // set：只接受一个 token；本站密钥永远只有一个
          if (body.tokens !== undefined) return json(400, { error: "本站只支持一个密钥，请只传 token" });
          const token = String(body.token ?? "").trim();
          raw.token = token;
          delete raw.tokens;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
          return json(200, { ok: true, token, note: "已热重载生效" });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }

      // 面板登录：校验密码 → 发会话 cookie
      if (req.method === "POST" && path === "/api/login") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        if (!panelAuthEnabled()) return json(400, { error: "面板登录未启用" });
        const pwd = String(body.password ?? "");
        if (pwd === liveCfg.panelPassword) {
          const token = randToken();
          panelSessions.add(token);
          return json(200, { ok: true }, { "set-cookie": setPanelCookie(token) });
        }
        return json(401, { error: "密码错误" });
      }

      // 面板退出：清会话 cookie
      if (req.method === "POST" && path === "/api/logout") {
        panelSessions.delete(cookieValue(req, "panel_session"));
        return json(200, { ok: true }, { "set-cookie": setPanelCookie(null) });
      }

      // 设置面板登录（开关 + 密码）。body: { enabled: boolean, password?: string }
      if (req.method === "POST" && path === "/api/panel-auth") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const enabled = body.enabled === true;
          if (enabled) {
            const pwd = String(body.password ?? "");
            if (!pwd && !raw.panelPassword) return json(400, { error: "开启登录需先设置密码" });
            if (pwd) raw.panelPassword = pwd;
          }
          raw.panelLogin = enabled;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
          panelSessions.clear(); // 改密码/开关后强制重登
          return json(200, { ok: true, enabled, note: "已热重载生效" });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }

      // 自动检测升级开关（只检测、从不自动升级）。body: { enabled: boolean }
      if (req.method === "POST" && path === "/api/upgrade-check-toggle") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          raw.autoCheckUpgrade = body.enabled === true;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
          return json(200, { ok: true, enabled: raw.autoCheckUpgrade, note: "已热重载生效" });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }

      if (req.method === "POST" && path === "/api/settings/stats") {
        // 概览状态窗口：写 config.json，并立即应用到当前进程（改粒度会丢弃旧时间桶）
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const stats = normalizeStatsConfig({
          blockCount: body.blockCount,
          blockMinutes: body.blockMinutes,
        });
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          raw.stats = stats;
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          liveCfg.stats = { ...stats };
          configureStats(stats);
          return json(200, { ok: true, stats, note: "已写入 config.json 并立即生效" });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }

      if (req.method === "POST" && path === "/api/server/reload") {
        // 热重载：不重启进程，重新读 config.json 并重建 Router
        try {
          const next = reloadRuntime();
          return json(200, {
            ok: true,
            note: "配置已热重载",
            templates: Object.keys(next.templates).length,
            instances: next.instances.length,
            models: router.modelList().length,
          });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }

      if (req.method === "POST" && path === "/api/server/restart") {
        // 完整重启：退出进程，Supervisor/启动脚本负责拉起
        setTimeout(() => {
          try { server.stop(true); } catch { /* ignore */ }
          process.exit(0);
        }, 250);
        return json(200, { ok: true, note: "服务正在重启，请稍候 1-2 秒" });
      }

      if (req.method === "POST" && path === "/api/provider/toggle") {
        // 按供应商（模板）整体开关：启停该模板下的所有实例
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const name = String(body.template ?? "");
          if (!name) return json(400, { error: "missing template" });
          const enabled = !!body.enabled;
          const insts: any[] = raw.instances ?? [];
          let n = 0;
          for (const i of insts) {
            if (i.template === name) { i.enabled = enabled; n++; }
          }
          // 旧格式 providers（无 instances）：改 providers 里的 enabled
          if (n === 0 && raw.providers && raw.providers[name]) {
            raw.providers[name].enabled = enabled;
            n = 1;
          }
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          // 同步内存：开关立即生效，不用为了开一个供应商重启服务
          for (const live of liveCfg.instances) {
            if (live.template === name) live.enabled = enabled;
          }
          return json(200, { ok: true, template: name, enabled, instances: n, note: enabled ? "已启用并立即生效" : "已停用并立即生效" });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }

      if (req.method === "POST" && path === "/api/instance/update") {
        // 更新某个实例的 proxy / apiKey / enabled（写 config.json，需重启生效）
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const id = String(body.id ?? "");
          const inst = (raw.instances ?? []).find((i: any) => i.id === id);
          // 兼容旧 config（没 instances 时改 providers）
          const target = inst ?? Object.values(raw.providers ?? {}).find((p: any) => true);
          if (!target) return json(404, { error: `unknown instance: ${id}` });
          if (body.name !== undefined) target.name = String(body.name).trim();
          if (body.proxy !== undefined) target.proxy = String(body.proxy);
          if (body.proxyPool !== undefined) target.proxyPool = String(body.proxyPool).trim();
                    if (body.noProxy !== undefined) target.noProxy = String(body.noProxy);
          if (body.ipFamily !== undefined) {
            const v = String(body.ipFamily);
            target.ipFamily = v === "ipv4" || v === "ipv6" ? v : "auto";
          }
          if (body.apiKey !== undefined) {
            // 传空串 = 清空密钥（用户明确留空）
            if (inst) target.apiKey = String(body.apiKey); else target.api_key = String(body.apiKey);
          }
          if (body.enabled !== undefined) target.enabled = !!body.enabled;
          // 模板声明的任意额外凭据字段（realm/cosy/deviceId/cookie/ cx/instances...）都允许写；
          // boolean 按布尔存，list 拆数组，其余按字符串存（避免 "false" 变成真值）。
          // 搜索供应商是合成模板（raw.templates 里没有），字段定义从源码注册表取。
          const searchTplUpdate = SEARCH_PROVIDERS[target.template];
          const tplFields = raw.templates?.[target.template]?.fields
            ?? (searchTplUpdate ? [
              ...(!searchTplUpdate || !searchTplUpdate.noAuth || searchTplUpdate.optionalKey ? [{ key: "apiKey", type: "password" }] : []),
              ...(searchTplUpdate.id === "google-pse" ? [{ key: "cx", type: "text" }] : []),
              ...(searchTplUpdate.id === "searxng" ? [{ key: "instances", type: "list" }] : []),
            ] : []);
          for (const field of tplFields) {
            if (field.key === "apiKey" || body[field.key] === undefined) continue;
            const v = body[field.key];
            target[field.key] = field.type === "boolean" ? v === true
              : field.type === "list" ? String(v).split(/[\n,]/).map(s => s.trim()).filter(Boolean)
              : String(v);
          }
          if (body.disabledModels !== undefined) {
            target.disabledModels = Array.isArray(body.disabledModels)
              ? body.disabledModels.map((m: any) => String(m)).filter(Boolean)
              : [];
          }
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          // 同步内存里的配置，否则 /api/config 仍返回旧值
          const live = liveCfg.instances.find(i => i.id === id);
          if (live) Object.assign(live, target);
          return json(200, { ok: true, note: "已生效" });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }

      if (req.method === "POST" && path === "/api/config/reset") {
        // 模板初始化 / 恢复默认设置：先把当前 config.json 备份成 .bak-<时间戳>，
        // 再按 config.example.json 重置模板，保留带真实密钥或已启用的实例。
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const example = JSON.parse(readFileSync(join(projectRoot(), "config.example.json"), "utf8"));
          const bak = `${cfgPath}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
          writeFileSync(bak, JSON.stringify(raw, null, 2));
          const { config, preserved, dropped, templates } = resetConfigFromExample(raw, example);
          writeFileSync(cfgPath, JSON.stringify(config, null, 2));
          reloadRuntime();
          return json(200, { ok: true, backup: bak, templates, preserved, dropped });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
      }

      if (req.method === "POST" && path === "/api/provider/action") {
        // 供应商特殊字段动作（如 DuMate 换票）：模板声明的按钮 → 后端实现
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        try {
          const r = await runProviderAction(String(body.template ?? ""), String(body.action ?? ""), body.body ?? {});
          return json(r.ok ? 200 : 400, r);
        } catch (e) {
          return json(500, { ok: false, error: String(e).slice(0, 120) });
        }
      }

      if (req.method === "POST" && path === "/api/instance/add") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const template = String(body.template ?? Object.keys(raw.templates ?? {})[0] ?? "");
          // 内置工具模板（MCP 工具实例）：不写进 config.templates（不参与模型路由），只作为实例来源。
          // 搜索供应商同理：合成模板，实例按 template=供应商 id 挂载。
          const BUILTIN_TOOL_TEMPLATES: Record<string, { type: string; models: string[]; fields: any[] }> = {
            websearch: { type: "websearch", models: [], fields: [] },
          };
          const searchTpl = SEARCH_PROVIDERS[template];
          const tpl = raw.templates?.[template] ?? BUILTIN_TOOL_TEMPLATES[template]
            ?? (searchTpl ? { type: "search", models: [], fields: [] } : undefined);
          if (!tpl) return json(400, { error: `unknown template: ${template}` });
          const id = String(body.id ?? `${template}-${Date.now().toString(36)}`).trim();
          if ((raw.instances ?? []).some((i: any) => i.id === id)) return json(400, { error: `duplicate id: ${id}` });
          raw.instances = raw.instances ?? [];
          const instance: Record<string, any> = {
            id, template, name: String(body.name ?? id),
            enabled: body.enabled === true,
            proxy: String(body.proxy ?? ""), apiKey: String(body.apiKey ?? ""),
            proxyPool: String(body.proxyPool ?? "").trim(),
            ipFamily: body.ipFamily === "ipv4" || body.ipFamily === "ipv6" ? body.ipFamily : "auto",
          };
          // 模板声明的额外凭据字段（realm/cosy/deviceId/ cx/instances...）在添加时一并保存；
          // boolean 按布尔存，list 按逗号/换行拆数组，其余按字符串存。
          for (const field of [...(tpl.fields ?? []), ...(searchTpl?.id === "google-pse" ? [{ key: "cx", type: "text" }] : []), ...(searchTpl?.id === "searxng" ? [{ key: "instances", type: "list" }] : [])]) {
            if (field.key === "apiKey" || body[field.key] === undefined) continue;
            const v = body[field.key];
            instance[field.key] = field.type === "boolean" ? v === true
              : field.type === "list" ? String(v).split(/[\n,]/).map(s => s.trim()).filter(Boolean)
              : String(v);
          }
          raw.instances.push(instance);
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
        logSystem("instance_add", `instance=${body.name ?? body.id ?? "unknown"}`);
          return json(200, { ok: true, id, note: "已热重载生效" });
        } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
      }

      if (req.method === "POST" && path === "/api/instance/delete") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const id = String(body.id ?? "");
          const before = (raw.instances ?? []).length;
          raw.instances = (raw.instances ?? []).filter((i: any) => i.id !== id);
          if (raw.instances.length === before) return json(404, { error: `unknown instance: ${id}` });
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          reloadRuntime();
        logSystem("instance_delete", `instance=${body.id ?? "unknown"}`);
          return json(200, { ok: true, note: "已热重载生效" });
        } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
      }

      if (req.method === "POST" && path === "/api/template/models") {
        // 保存模板的模型清单（勾选 = 增加，取消勾选 = 移除，垃圾箱 = 从清单删掉）
        // body: { template: string, models: string[] }
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const tplName = String(body.template ?? "");
        const models: string[] | null = Array.isArray(body.models)
          ? [...new Set<string>(body.models.filter((m: any) => typeof m === "string" && m.trim()).map((m: string) => m.trim()))]
          : null;
        if (!models) return json(400, { error: "models must be an array" });
        if (models.length === 0) return json(400, { error: "至少保留一个模型，否则该模板不提供任何模型" });
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const tpl = raw.templates?.[tplName];
          if (!tpl) return json(404, { error: `unknown template: ${tplName}` });
          const beforeModels: string[] = Array.isArray(tpl.models)
            ? [...new Set<string>(tpl.models.filter((m: any) => typeof m === "string" && m.trim()).map((m: string) => m.trim()))]
            : [];
          const before = new Set(beforeModels);
          tpl.models = models.sort();
          // 模板模型被移除后，实例上残留的 disabledModels 同名项清掉，避免留下垃圾配置
          const kept = new Set<string>(tpl.models);
          for (const inst of raw.instances ?? []) {
            if (inst.template !== tplName || !Array.isArray(inst.disabledModels)) continue;
            inst.disabledModels = inst.disabledModels.filter((m: any) => kept.has(m));
          }
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          // 同步内存里的配置，否则 /api/config 仍返回旧值
          const live = liveCfg.templates[tplName];
          if (live) live.models = [...tpl.models];
          reloadRuntime();
          return json(200, {
            ok: true,
            template: tplName,
            count: tpl.models.length,
            added: models.filter((m: string) => !before.has(m)).length,
            removed: beforeModels.filter((m: string) => !kept.has(m)).length,
            note: "已热重载生效",
          });
        } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
      }

      if (req.method === "POST" && path === "/api/models/toggle") {
        // 颗粒度在实例级：传 instanceId + modelId + enabled，改该实例的 disabledModels
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const iid = String(body.instanceId ?? "");
          const modelId = String(body.modelId ?? "");
          const inst = (raw.instances ?? []).find((i: any) => i.id === iid);
          if (!inst) return json(404, { error: `unknown instance: ${iid}` });
          const disabled = new Set<string>(Array.isArray(inst.disabledModels) ? inst.disabledModels : []);
          if (body.enabled === false) disabled.add(modelId); else disabled.delete(modelId);
          inst.disabledModels = [...disabled];
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          return json(200, { ok: true, disabledModels: inst.disabledModels });
        } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
      }

      if (req.method === "POST" && (path === "/v1/chat/completions" || path === "/chat/completions")) {
        let body: Record<string, any>;
        try {
          body = (await req.json()) as Record<string, any>;
        } catch {
          return json(400, { error: "invalid json" });
        }

        // 小写键的原始 header：客户端自带的 session id 要靠它识别
        const rawHeaders: Record<string, string> = {};
        req.headers.forEach((v, k) => { rawHeaders[k] = v; });
        const session =
          rawHeaders["x-session-id"] ||
          rawHeaders["x-opencode-session"] ||
          rawHeaders["x-opencode-session-id"] ||
          rawHeaders["x-session-affinity"] ||
          (Array.isArray(body.messages)
            ? (body.messages.find((x: any) => x?.role === "user")?.content as string) || ""
            : "") ||
          "default";

        const resolved = router.pick(String(body.model ?? ""), String(session));
        if (!resolved) return json(404, { error: `unknown model: ${body.model}` });

        const result = await router.chat(resolved, body, rawHeaders, String(session));

        if (result.status === 200 && result.body) {
          const headers: Record<string, string> = { ...(result.headers ?? {}) };
          if (!headers["content-type"]) headers["content-type"] = "text/event-stream";
          headers["cache-control"] = "no-cache";
          return new Response(result.body, { status: 200, headers });
        }

        // 非 200：把上游的错误体透出来，别吞掉
        let text = "";
        try {
          text = result.body ? await new Response(result.body).text() : "";
        } catch {
          /* ignore */
        }
        const outStatus = result.status;
        const headers: Record<string, string> = { "content-type": "application/json", ...(result.headers ?? {}) };
        // 对外 503 等瞬时错误：给个 Retry-After，引导下游退避重试
        if (outStatus === 503 && !headers["retry-after"] && !headers["Retry-After"]) headers["Retry-After"] = "30";
        return new Response(text || JSON.stringify({ error: `upstream ${result.status}` }), {
          status: outStatus, headers,
        });
      }

      /* ── /v1/messages：Claude Messages API 对外 ── */
      if (req.method === "POST" && (path === "/v1/messages" || path === "/messages")) {
        let body: Record<string, any>;
        try { body = (await req.json()) as Record<string, any>; } catch { return json(400, { error: "invalid json" }); }

        const rawHeaders: Record<string, string> = {};
        req.headers.forEach((v, k) => { rawHeaders[k] = v; });
        const session = rawHeaders["x-session-id"] || "claude-default";

        const chat = claudeReqToChat(body);
        const wantStream = body.stream === true;
        const resolved = router.pick(String(chat.model ?? ""), session);
        if (!resolved) return claudeError(404, `unknown model: ${chat.model}`);

        const result = await router.chat(resolved, chat, rawHeaders, session);

        if (result.status !== 200 || !result.body) {
          let text = "";
          try { text = result.body ? await new Response(result.body).text() : ""; } catch {}
          return claudeError(result.status, text || `upstream ${result.status}`);
        }

        // 上游一律流式；客户端要非流式就聚合
        if (!wantStream) {
          const aggregated = await aggregateSSE(result.body);
          return json(200, chatResToClaude(aggregated, String(chat.model)));
        }
        return new Response(chatStreamToClaude(result.body, String(chat.model)), {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
        });
      }

      /* ── /v1/responses：OpenAI Responses API 对外 ── */
      if (req.method === "POST" && (path === "/v1/responses" || path === "/responses")) {
        let body: Record<string, any>;
        try { body = (await req.json()) as Record<string, any>; } catch { return json(400, { error: "invalid json" }); }

        const rawHeaders: Record<string, string> = {};
        req.headers.forEach((v, k) => { rawHeaders[k] = v; });
        const session = rawHeaders["x-session-id"] || "responses-default";

        const chat = responsesReqToChat(body);
        const wantStream = body.stream === true;
        const resolved = router.pick(String(chat.model ?? ""), session);
        if (!resolved) return json(404, { error: { message: `unknown model: ${chat.model}`, type: "invalid_request_error" } });

        const result = await router.chat(resolved, chat, rawHeaders, session);

        if (result.status !== 200 || !result.body) {
          let text = "";
          try { text = result.body ? await new Response(result.body).text() : ""; } catch {}
          const outStatus = result.status;
          const headers: Record<string, string> = { "content-type": "application/json" };
          if (outStatus === 503) headers["Retry-After"] = "30";
          return new Response(text || JSON.stringify({ error: { message: `upstream ${result.status}` } }), {
            status: outStatus, headers,
          });
        }

        if (!wantStream) {
          const aggregated = await aggregateSSE(result.body);
          return json(200, chatResToResponses(aggregated, String(chat.model)));
        }
        return new Response(chatStreamToResponses(result.body, String(chat.model)), {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
        });
      }

      /* ── /v1/embeddings：OpenAI 兼容嵌入 ── */
      if (req.method === "POST" && (path === "/v1/embeddings" || path === "/embeddings")) {
        let body: Record<string, any>;
        try { body = (await req.json()) as Record<string, any>; } catch { return json(400, { error: "invalid json" }); }
        const session = "embeddings";
        const resolved = router.pick(String(body.model ?? ""), session);
        if (!resolved) return json(404, { error: { message: `unknown model: ${body.model}`, type: "invalid_request_error" } });
        const result = await router.embed(resolved, body, session);
        if (result.status === 200 && result.body) {
          const headers: Record<string, string> = { ...(result.headers ?? {}) };
          if (!headers["content-type"]) headers["content-type"] = "application/json";
          return new Response(result.body, { status: 200, headers });
        }
        let text = "";
        try { text = result.body ? await new Response(result.body).text() : ""; } catch {}
        const outStatus = result.status;
        const headers: Record<string, string> = { "content-type": "application/json", ...(result.headers ?? {}) };
        if (outStatus === 503 && !headers["retry-after"] && !headers["Retry-After"]) headers["Retry-After"] = "30";
        return new Response(text || JSON.stringify({ error: `upstream ${result.status}` }), {
          status: outStatus, headers,
        });
      }

      /* ── /v1/search：聚合搜索端口（provider 即选供应商，实例多出时加权+故障转移） ── */
      if (req.method === "POST" && (path === "/v1/search" || path === "/search")) {
        let body: Record<string, any>;
        try { body = (await req.json()) as Record<string, any>; } catch { return json(400, { error: "invalid json" }); }
        const providerId = String(body.provider ?? body.model ?? "").trim();
        const query = String(body.query ?? "").trim();
        if (!providerId) return json(400, { error: `missing provider（供应商 id：${Object.keys(SEARCH_PROVIDERS).join(" / ")}）` });
        if (!query) return json(400, { error: "missing query" });
        const maxResults = Math.max(1, Math.min(10, Number(body.max_results ?? 5) || 5));
        const r = await runSearch(providerId, query, maxResults, body.search_type ? String(body.search_type) : undefined);
        if (r.status !== 200) return json(r.status, { error: r.error });
        return json(200, { provider: r.provider, query, results: r.results, totalResults: r.totalResults, answer: r.answer ?? null, via: r.via });
      }

      /* ── /api/mcp：MCP 工具端点（search / embed） ── */
      if (req.method === "POST" && path === "/api/mcp") {
        return handleMcp(req, mcpTools());
      }

      return json(404, { error: "not found" });
    },
  });

  return server;
}

/** Claude 协议的错误体 */
function claudeError(status: number, message: string): Response {
  const type = status === 404 ? "not_found_error" : status === 401 ? "authentication_error" : "api_error";
  return new Response(JSON.stringify({ type: "error", error: { type, message } }), {
    status, headers: { "content-type": "application/json" },
  });
}

/** 把 OpenAI SSE 流聚合成一个非流式 chat 响应对象 */
async function aggregateSSE(stream: ReadableStream<Uint8Array>): Promise<any> {
  const dec = new TextDecoder();
  const reader = stream.getReader();

  // 先读第一块判断：上游可能直接回非流式 JSON（当内部请求 stream:false 时）
  let first = "";
  const firstChunk = await reader.read();
  const firstText = firstChunk.done ? "" : dec.decode(firstChunk.value, { stream: true });
  const trimmed = firstText.trimStart();
  if (trimmed && !trimmed.startsWith("data:") && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
    // 非流式 JSON：把剩余读完直接解析
    let all = firstText;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      all += dec.decode(value, { stream: true });
    }
    try { reader.releaseLock(); } catch {}
    try { return JSON.parse(all); } catch { return { choices: [] }; }
  }

  let buf = firstText;
  let content = "";
  let finish: string | null = null;
  const toolCalls: any[] = [];
  let usage: any = null;
  let id = `chatcmpl-${Date.now().toString(36)}`;
  let model = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const data = t.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let ev: any;
      try { ev = JSON.parse(data); } catch { continue; }
      if (ev.id) id = ev.id;
      if (ev.model) model = ev.model;
      if (ev.usage) usage = ev.usage;
      const ch = ev.choices?.[0];
      if (!ch) continue;
      if (ch.delta?.content) content += ch.delta.content;
      for (const tc of ch.delta?.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        if (!toolCalls[idx]) toolCalls[idx] = { id: tc.id, type: "function", function: { name: tc.function?.name ?? "", arguments: "" } };
        if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    }
  }

  const message: any = { role: "assistant", content: content || null };
  const calls = toolCalls.filter(Boolean);
  if (calls.length) message.tool_calls = calls;
  return {
    id, object: "chat.completion", model, created: Math.floor(Date.now() / 1000),
    choices: [{ index: 0, message, finish_reason: finish ?? "stop" }],
    usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}
