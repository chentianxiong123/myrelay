/**
 * 面板 API（/api/*）—— 管理后台那一套。
 *
 * 从 src/server.ts 抽出来：server.ts 原本堆着 50 多个 if (path === ...)
 * 分支，对外协议那一段在 routes/v1.ts，面板这一段在这里。
 *
 * 覆盖：
 *   GET  /api/stats/*        概览 / 状态块 / 供应商健康
 *   GET  /api/config         模板与实例（含搜索供应商合成模板）
 *   GET  /api/proxy-pools    代理池列表
 *   GET  /api/logs           日志读取（requests / system）
 *   POST /api/login /logout /panel-auth    面板登录
 *   POST /api/config/*       改配置（日志等级、绑定、冷却规则…）
 *   POST /api/instance/*     实例增删改 / 解除隔离
 *   POST /api/proxy-pool/*   池增删改 / 测速 / 应用 / 同步 mihomo
 *   POST /api/provider/action 成长中心动作（签到 / 积分 / 任务）
 *   POST /api/mcp            MCP 工具端点
 *
 * 面板登录校验不在这里 —— server.ts 在所有 /api/* 之前统一拦截。
 */

import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { projectRoot, normalizeStatsConfig, loadConfig, resetConfigFromExample, isLocalProxy, normalizeLogLevel, normalizeCooldownRules, normalizeMonitorConfig } from "../config.ts";
import type { AppConfig } from "../config.ts";
import { clearLogsBefore, readLogByDate, getOverview, getProviderStats, getStatusBlocks, getInstanceStats, getStatsConfig, configureStats, configureLogLevel, getLogLevel, readLogTail, clearLogs, setSilentRecord, setLogPath, logSystem, getMonitorConfig, configureMonitor } from "../monitor.ts";
import { getVersion, getCommit } from "../version.ts";
import { checkUpgrade } from "../upgrade.ts";
import { probeUpstream } from "../probe.ts";
import { probeAlive } from "../net.ts";
import { runProviderAction } from "../providers/actions.ts";
import { getSearchProvider, searchProviderList, SEARCH_PROVIDERS } from "../search/index.ts";
import { handleMcp, type McpTool } from "../mcp.ts";
import { json } from "../http.ts";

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
 * 面板 API 的依赖注入。
 *
 * liveCfg / router / gatewayKeys 三个都是**热重载会换掉**的（reloadRuntime 里重建），
 * 所以必须是 **getter** 而不是快照 —— 否则 config.json 被外部改动后热重载了，
 * 面板读到的还是旧配置。
 */
export interface PanelDeps {
  /** 当前生效的配置（热重载后是新对象） */
  cfg: () => AppConfig;
  /** 替换当前配置对象（对应原来的 `liveCfg = {...}` 重新赋值） */
  setCfg: (next: AppConfig) => void;
  /** 当前生效的 Router（热重载后是重建的） */
  router: () => import("../router.ts").Router;
  /** 当前生效的网关密钥集合 */
  gatewayKeys: () => string[];
  /** 重建运行时（读 config.json → 新 Router + 新 stats） */
  reloadRuntime: () => AppConfig;
  /** 面板登录是否启用 */
  panelAuthEnabled: () => boolean;
  /** 请求是否已通过面板登录 */
  panelAuthed: (req: Request) => boolean;
  /** 面板登录会话集合（内存态；重启即失效） */
  panelSessions: () => Set<string>;
  /** 当前 HTTP server 实例（/api/server/restart 用它优雅停机） */
  server: () => { stop: (closeActiveConnections?: boolean) => void };
  /** 生成面板会话 cookie */
  setPanelCookie: (token: string | null) => string;
  /** 取 cookie 值 */
  cookieValue: (req: Request, name: string) => string;
  /** 随机 token */
  randToken: () => string;
  /** MCP 工具列表 */
  mcpTools: () => McpTool[];
  /** 网关鉴权 */
  authed: (req: Request, path: string) => boolean;
}

/**
 * 处理 /api/* 面板路由。
 * 返回 null = 这个 path 不是面板端点，交给上层继续匹配。
 */
/**
 * 按 id 找到要改的实例目标。
 *
 * 新格式：raw.instances 里 id 相同的那个。
 * 旧格式（只有 providers、没有 instances）：providers 的键是模板名，加载时转成
 * id = `${name}-default` 的实例（见 config.ts 的 loadConfig），所以按这个约定反查。
 *
 * 找不到就返回 null —— 绝不拿「第一个」凑数：那样传一个不存在的 id 会改到
 * 别人身上，且不会报错。
 */
export function findInstanceTarget(raw: any, id: string): { target: any; isLegacy: boolean } | null {
  const inst = (Array.isArray(raw?.instances) ? raw.instances : []).find((i: any) => i?.id === id);
  if (inst) return { target: inst, isLegacy: false };
  const legacyName = id.endsWith("-default") ? id.slice(0, -"-default".length) : id;
  const legacy = raw?.providers?.[legacyName];
  if (legacy && typeof legacy === "object") return { target: legacy, isLegacy: true };
  return null;
}

export async function handlePanel(req: Request, path: string, url: URL, deps: PanelDeps): Promise<Response | null> {
  // ---- 面板 API（cpa 式实时监控：概览 + 趋势 + 实例红绿）----
  if (path === "/api/stats/summary") return json(200, getOverview());

  if (path === "/api/stats/blocks") {
    // 块数与粒度来自 config.json 的 stats，前端标题不再写死
    return json(200, { blocks: getStatusBlocks(), ...getStatsConfig() });
  }

  if (path === "/api/stats/providers") {
    // 请求数来自 monitor；状态来自 Gateway 真实实例健康（不是错误率推算）
    const stats = getProviderStats();
    const gw = deps.router().status();
    const byTemplate = new Map<string, { cooling: number; failed: number; total: number }>();
    for (const inst of deps.cfg().instances) {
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
      token: deps.cfg().token,
      enabled: deps.gatewayKeys().length > 0,
      note: deps.cfg().token ? "本站已启用密钥" : "当前未启用鉴权",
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
      ...Object.entries(deps.cfg().templates).map(([name, t]) => ({
        name, type: t.type, upstream: t.upstream ?? "", models: t.models ?? [],
        fields: t.fields ?? [{ key: "apiKey", label: "API 密钥", required: false, secret: true }],
        keyUrl: t.keyUrl ?? "",
        noKeyRequired: t.noKeyRequired ?? false,
        // 成长中心动作声明（签到/积分/额度/任务领奖）→ 面板据此渲染按钮
        actions: t.actions ?? [],
      })),
      ...searchTemplates,
    ];
    const gatewayAuth = { enabled: deps.gatewayKeys().length > 0, keyCount: deps.gatewayKeys().length };
    const gw = deps.router().status();
    const instStats = new Map(getInstanceStats().map(s => [s.id, s]));
    const instances = deps.cfg().instances.map(i => ({
      ...i,
      enabled: i.enabled === true,
      apiKey: i.apiKey ?? "",
      templateModels: deps.cfg().templates[i.template]?.models ?? [],
      health: gw.health[i.id] ?? null,
      stats: instStats.get(i.id) ?? { success: 0, failure: 0, total: 0, error_rate: 0, status: "idle" },
    }));
    // 模型页：按实例分组，每个实例有自己的模型开关（颗粒度在实例级）
    const perInstance = deps.cfg().instances.map(i => {
      const tplModels = deps.cfg().templates[i.template]?.models ?? [];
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
        bind: deps.cfg().bind,
        port: deps.cfg().port,
        strategy: deps.cfg().strategy,
        cooldownMs: deps.cfg().cooldownMs,
        quotaCooldownMs: deps.cfg().quotaCooldownMs ?? 300000,
        cooldownStrategy: deps.cfg().cooldownStrategy,
        cooldownMaxMs: deps.cfg().cooldownMaxMs ?? 1800000,
        cooldownRules: deps.cfg().cooldownRules ?? [],
        sticky: deps.cfg().sticky,
        stats: getStatsConfig(),
        monitor: getMonitorConfig(),
      },
      testPrompt: deps.cfg().testPrompt ?? "",
      models: deps.router().modelList(),       // /v1/models（含默认模板的裸名别名）
      modelCount: countDistinctModels(deps.router().modelList()),
      perInstance,                      // 面板用：逐实例模型开关
      stickyCount: Object.keys(gw.sticky).length,
      loadedAt: new Date().toISOString(), // 配置快照时间，面板用来判断数据新鲜度
    });
  }

  if (path === "/api/proxy-pools") {
    const pools = deps.cfg().proxyPools ?? {};
    const usage: Record<string, number> = {};
    for (const i of deps.cfg().instances) {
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
    return json(200, { loginEnabled: deps.panelAuthEnabled(), authed: deps.panelAuthed(req) });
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
    return json(200, { version: getVersion(), commit: getCommit(), autoCheck: deps.cfg().autoCheckUpgrade });
  }

  if (path === "/api/upgrade/check") {
    return json(200, await checkUpgrade(deps.cfg().autoCheckUpgrade));
  }

  if (path === "/api/test-prompt") {
    return json(200, { prompt: deps.cfg().testPrompt ?? "" });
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
      deps.setCfg({ ...deps.cfg(), logLevel: level });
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
      deps.reloadRuntime();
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
      if (body.cooldownMs !== undefined) { raw.cooldownMs = +body.cooldownMs; deps.setCfg({ ...deps.cfg(), cooldownMs: +body.cooldownMs }); }
      if (body.quotaCooldownMs !== undefined) { raw.quotaCooldownMs = +body.quotaCooldownMs; deps.setCfg({ ...deps.cfg(), quotaCooldownMs: +body.quotaCooldownMs }); }
      if (body.cooldownStrategy !== undefined) { raw.cooldownStrategy = body.cooldownStrategy; deps.setCfg({ ...deps.cfg(), cooldownStrategy: body.cooldownStrategy }); }
      if (body.cooldownMaxMs !== undefined) { raw.cooldownMaxMs = +body.cooldownMaxMs; deps.setCfg({ ...deps.cfg(), cooldownMaxMs: +body.cooldownMaxMs }); }
      if (body.cooldownRules !== undefined) {
        raw.cooldownRules = body.cooldownRules;
        deps.setCfg({ ...deps.cfg(), cooldownRules: normalizeCooldownRules(body.cooldownRules) });
      }
      writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
      // 热更新网关
      deps.reloadRuntime();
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
      deps.router().gateway.unban(instanceId);
      logSystem("instance_unbanned", `instance=${instanceId}`, "info");
      deps.reloadRuntime();
      return json(200, { ok: true });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }

  if (req.method === "POST" && path === "/api/proxy/test") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const { testProxy } = await import("../net.ts");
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
      const { testProxy } = await import("../net.ts");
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
        const { parseProxyBatch } = await import("../net.ts");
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
        deps.reloadRuntime();
        return json(200, { ok: true, name, created, total: lines.length });
      }
      writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
      deps.reloadRuntime();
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
      deps.reloadRuntime();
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
      deps.reloadRuntime();
      return json(200, { ok: true, created, updated, unchanged, total: listeners.length, pools: Object.keys(raw.proxyPools).length, mode: syncCfg.mode });
    } catch (e) { return json(500, { error: String(e).slice(0, 160) }); }
  }

  if (req.method === "POST" && path === "/api/models/probe") {
    // 上游模型探测：每个上游的 /models 路径规则不同，见 src/probe.ts
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const instId = String(body.instanceId ?? "");
    const inst = deps.cfg().instances.find(i => i.id === instId);
    if (!inst) return json(404, { error: `unknown instance: ${instId}` });
    const tpl = deps.cfg().templates[inst.template];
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
    const targets = deps.cfg().instances.filter(i => !tplFilter || i.template === tplFilter);
    if (!targets.length) return json(200, { ok: true, total: 0, reachable: 0, results: {} });
    const pools = deps.cfg().proxyPools ?? {};
    const results: Record<string, { ok: boolean; url: string; count?: number; error?: string; status?: number; unsupported?: boolean }> = {};
    // 手动点「一键测试」才跑。并发 4 路，但每个请求前随机等 200~1500ms，
    // 避免所有请求同一时刻齐发把上游打挂。失败就是失败，不重试、不掩盖。
    const CONCURRENCY = 4;
    const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        const inst = targets[cursor++];
        const tpl = deps.cfg().templates[inst.template];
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
      deps.reloadRuntime();
      return json(200, { ok: true, prompt: raw.testPrompt, note: "已热重载生效" });
    } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
  }


  // 面板「测试模型」：走真实转发链路，但不记 stats、不触发冷却（silent）
  // body: { instanceId, model, prompt, maxTokens? }
  if (req.method === "POST" && path === "/api/models/test") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const instId = String(body.instanceId ?? "");
    const inst = deps.cfg().instances.find(i => i.id === instId);
    if (!inst) return json(404, { error: `unknown instance: ${instId}` });
    const tpl = deps.router().templates.get(inst.template);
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
        result = await deps.router().chat(resolved, {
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
        deps.reloadRuntime();
        return json(200, { ok: true, token: key, note: "已热重载生效" });
      }
      if (action === "clear") {
        raw.token = "";
        delete raw.tokens;
        writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
        deps.reloadRuntime();
        return json(200, { ok: true, token: "", note: "已关闭鉴权，已热重载生效" });
      }
      // set：只接受一个 token；本站密钥永远只有一个
      if (body.tokens !== undefined) return json(400, { error: "本站只支持一个密钥，请只传 token" });
      const token = String(body.token ?? "").trim();
      raw.token = token;
      delete raw.tokens;
      writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
      deps.reloadRuntime();
      return json(200, { ok: true, token, note: "已热重载生效" });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }


  // 面板登录：校验密码 → 发会话 cookie
  if (req.method === "POST" && path === "/api/login") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    if (!deps.panelAuthEnabled()) return json(400, { error: "面板登录未启用" });
    const pwd = String(body.password ?? "");
    if (pwd === deps.cfg().panelPassword) {
      const token = deps.randToken();
      deps.panelSessions().add(token);
      return json(200, { ok: true }, { "set-cookie": deps.setPanelCookie(token) });
    }
    return json(401, { error: "密码错误" });
  }


  // 面板退出：清会话 cookie
  if (req.method === "POST" && path === "/api/logout") {
    deps.panelSessions().delete(deps.cookieValue(req, "panel_session"));
    return json(200, { ok: true }, { "set-cookie": deps.setPanelCookie(null) });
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
      deps.reloadRuntime();
      deps.panelSessions().clear(); // 改密码/开关后强制重登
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
      deps.reloadRuntime();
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
      // 走 setCfg 换掉整个配置对象，而不是就地改 deps.cfg() 返回的那个对象 ——
      // 后者绕过了替换语义（其它持有者还握着旧对象），且与本文件其它改配置的接口不一致。
      deps.setCfg({ ...deps.cfg(), stats: { ...stats } });
      configureStats(stats);
      return json(200, { ok: true, stats, note: "已写入 config.json 并立即生效" });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }


  if (req.method === "POST" && path === "/api/settings/monitor") {
    // 面板红绿灯口径（错误率阈值）：写 config.json，并立即生效
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const monitor = normalizeMonitorConfig({
      errorRateThreshold: body.errorRateThreshold,
    });
    const cfgPath = join(projectRoot(), "config.json");
    try {
      const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
      raw.monitor = monitor;
      writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
      deps.setCfg({ ...deps.cfg(), monitor: { ...monitor } });
      configureMonitor(monitor);
      return json(200, { ok: true, monitor, note: "已写入 config.json 并立即生效" });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }


  if (req.method === "POST" && path === "/api/server/reload") {
    // 热重载：不重启进程，重新读 config.json 并重建 Router
    try {
      const next = deps.reloadRuntime();
      return json(200, {
        ok: true,
        note: "配置已热重载",
        templates: Object.keys(next.templates).length,
        instances: next.instances.length,
        models: deps.router().modelList().length,
      });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }


  if (req.method === "POST" && path === "/api/server/restart") {
    // 完整重启：退出进程，Supervisor/启动脚本负责拉起
    setTimeout(() => {
      try { deps.server().stop(true); } catch { /* ignore */ }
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
      for (const live of deps.cfg().instances) {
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
      const found = findInstanceTarget(raw, id);
      if (!found) return json(404, { error: `unknown instance: ${id}` });
      const { target, isLegacy } = found;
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
        if (isLegacy) target.api_key = String(body.apiKey); else target.apiKey = String(body.apiKey);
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
      const live = deps.cfg().instances.find(i => i.id === id);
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
      deps.reloadRuntime();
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
      deps.reloadRuntime();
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
      deps.reloadRuntime();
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
      const live = deps.cfg().templates[tplName];
      if (live) live.models = [...tpl.models];
      deps.reloadRuntime();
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


  /* ── /api/mcp：MCP 工具端点（search / embed） ── */
  if (req.method === "POST" && path === "/api/mcp") {
    return handleMcp(req, deps.mcpTools());
  }


  return null;
}
