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
 *   POST /api/backup        触发备份（config.json + logs -> backup/）
 *   POST /api/login /logout /panel-auth    面板登录
 *   POST /api/config/*       改配置（日志等级、绑定、冷却规则…）
 *   POST /api/instance/*     实例增删改 / 解除隔离
 *   POST /api/proxy-pool/*   池增删改 / 测速 / 应用 / 同步 mihomo
 *   POST /api/provider/action 成长中心动作（签到 / 积分 / 任务）
 *   POST /api/mcp            MCP 工具端点
 *
 * 面板登录校验不在这里 —— server.ts 在所有 /api/* 之前统一拦截。
 */

import { readFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import { join, extname } from "node:path";
import { spawnSync } from "node:child_process";
import { projectRoot, normalizeStatsConfig, loadConfig, resetConfigFromExample, isLocalProxy, normalizeLogLevel, normalizeCooldownRules, normalizeMonitorConfig, normalizeDailyTest, readConfigFile, writeConfigFile, configPath, updateConfigFile } from "../config.ts";
import type { AppConfig } from "../config.ts";
import { clearLogsBefore, readLogByDate, getOverview, getProviderStats, getStatusBlocks, getInstanceStats, getStatsConfig, getLogLevel, readLogTail, clearLogs, runSilent, setLogPath, getLogDir, logSystem, getMonitorConfig } from "../monitor.ts";
import { getVersion, getCommit } from "../version.ts";
import { checkUpgrade } from "../upgrade.ts";
import { probeUpstream } from "../probe.ts";
import { probeAlive } from "../net.ts";
import { runProviderAction } from "../providers/actions.ts";
import { getSearchProvider, searchProviderList, SEARCH_PROVIDERS } from "../search/index.ts";
import { handleMcp, type McpTool } from "../mcp.ts";
import { json } from "../http.ts";
import { applyTestOutcomes, pickTestModel, runChatTest, runWithConcurrency } from "../test-run.ts";
import { listProviders as listMihomoProviders, listNodes as listMihomoNodes, healthCheckProvider, reloadConfig as reloadMihomoConfig, controllerBase, type MihomoConn } from "../mihomo-control.ts";
import { getAllExitMeta, recordExitTest, forgetExit } from "../exit-meta.ts";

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

/** 为实例解析一个当前可用的出站 proxy 字符串（用于显示/探测场景；真实请求走 router） */
export function egressProxyForInstance(cfg: AppConfig, router: any, inst: any): string {
  const pickUrl = (ex: any) => (ex && ex.isActive !== false && !isLocalProxy(ex.url) ? ex.url : "");
  if (inst.exit && cfg.exits?.[inst.exit]) return pickUrl(cfg.exits[inst.exit]);
  const n = inst.proxyPool;
  if (n && n !== "__none__") {
    if (cfg.proxyPools?.[n] && !cfg.exits?.[n]) {
      const pool = cfg.proxyPools[n];
      const name = router?.gateway?.pickPoolExit?.(inst.id, n, pool, cfg.exits ?? {});
      return name ? pickUrl(cfg.exits?.[name]) : "";
    }
    if (cfg.exits?.[n]) return pickUrl(cfg.exits[n]);
    if (n === "ech") return "ECH";
  }
  if (inst.proxies?.length) return inst.proxies[0];
  if (inst.proxy) return inst.proxy;
  return "";
}

/**
 * 面板 API 的依赖注入。
 *
 * liveCfg / router / gatewayKeys 三个都是**热重载会换掉**的（reloadRuntime 里重建），
 * 所以必须是 **getter** 而不是快照 —— 否则 config.json 被外部改动后热重载了，
 * 面板读到的还是旧配置。
 */
/**
 * SSE 流式返回：每完成一项立刻推一条，前端逐条渲染。
 *
 * 为什么必须有：27 个代理池、30+ 个实例的批量探测/测速要跑几十秒，
 * 一次性 `json()` 返回 = 界面长时间只有「测速中…」，看着像卡死。
 */
export function sseStream(run: (emit: (obj: unknown) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const emit = (obj: unknown) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { closed = true; }
      };
      try {
        await run(emit);
      } catch (e) {
        emit({ type: "error", error: String((e as Error)?.message ?? e).slice(0, 300) });
      } finally {
        if (!closed) {
          try { controller.enqueue(encoder.encode("data: [DONE]\n\n")); controller.close(); } catch { /* 客户端已断开 */ }
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      connection: "keep-alive",
    },
  });
}

/** 固定并发跑一批任务：谁先完成先回调（不攒到最后一次性返回） */
export interface PanelDeps {
  /** 当前生效的配置（热重载后是新对象） */
  cfg: () => AppConfig;
  /** 当前生效的 Router（热重载后是重建的） */
  router: () => import("../router.ts").Router;
  /** 当前生效的网关密钥集合 */
  gatewayKeys: () => string[];
  /** 重建运行时（读 config.json → 新 Router + 新 stats） */
  reloadRuntime: () => AppConfig;
  /**
   * 最近一次读 config.json 失败的信息；null = 正常。
   * 面板要能把它显示出来 —— 否则「配置写坏了但界面一片绿」就是最坏的情况。
   */
  configError: () => { at: string; path: string; message: string } | null;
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
  /**
   * 单实例搜索探测（面板「搜索供应商 → 一键测试示例」用）：
   * 直接打指定实例，不走选路、不记统计，返回命中数 + 耗时。
   */
  /** 每日任务：状态查询 + 立即跑一次（调度器在 server.ts 里建） */
  dailyTest?: {
    status: () => { templates: Record<string, any>; running: boolean };
    runNow: (template: string) => Promise<any>;
  };
  searchProbe?: (
    instance: import("../config.ts").InstanceConfig,
    query: string,
  ) => Promise<{ ok: boolean; hits?: number; totalResults?: number | null; answer?: string | null; elapsedMs: number; error?: string }>;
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
  // ---- ops: trigger backup (config.json + logs -> backup/) ----
  if (req.method === "POST" && path === "/api/backup") {
    const ts = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
    const backupDir = join(projectRoot(), "backup");
    mkdirSync(backupDir, { recursive: true });
    const out = join(backupDir, `myrelay-${ts}.tgz`);
    const r = spawnSync("tar", ["czf", out, "config.json", "logs/"], { cwd: projectRoot() });
    if (r.status !== 0) return json(500, { error: "backup failed" });
    return json(200, { file: out });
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
        dailyTest: deps.cfg().dailyTest,
        stats: getStatsConfig(),
        monitor: getMonitorConfig(),
      },
      testPrompt: deps.cfg().testPrompt ?? "",
      models: deps.router().modelList(),       // /v1/models（含默认模板的裸名别名）
      modelCount: countDistinctModels(deps.router().modelList()),
      perInstance,                      // 面板用：逐实例模型开关
      stickyCount: Object.keys(gw.sticky).length,
      exits: deps.cfg().exits ?? {},
      proxyPools: deps.cfg().proxyPools ?? {},
      exitHealth: gw.exitHealth ?? {},
      pairHealth: gw.pairHealth ?? {},
      configError: deps.configError(),   // 非 null = 上次热重载失败，旧配置还在跑
      loadedAt: new Date().toISOString(), // 配置快照时间，面板用来判断数据新鲜度
    });
  }

  if (path === "/api/exits") {
    const exits = deps.cfg().exits ?? {};
    const pools = deps.cfg().proxyPools ?? {};
    const gw = deps.router().status();
    const usedByPools: Record<string, string[]> = {};
    for (const [pname, pool] of Object.entries(pools)) {
      for (const ex of pool.exits ?? []) (usedByPools[ex] ??= []).push(pname);
    }
    const boundInstances: Record<string, number> = {};
    for (const i of deps.cfg().instances) {
      const n = i.exit || (i.proxyPool && exits[i.proxyPool] && !pools[i.proxyPool] ? i.proxyPool : "");
      if (n) boundInstances[n] = (boundInstances[n] ?? 0) + 1;
    }
    return json(200, {
      exits: Object.fromEntries(Object.entries(exits).map(([name, ex]) => [name, {
        url: ex.url,
        type: ex.type ?? "http",
        isActive: ex.isActive !== false,
        noProxy: ex.noProxy ?? "",
        bound: boundInstances[name] ?? 0,
        pools: usedByPools[name] ?? [],
        health: gw.exitHealth[name] ?? null,
        meta: getAllExitMeta()[name] ?? null,
        worker: ex.worker === true,
        provider: ex.provider,
      }])),
    });
  }

  if (path === "/api/proxy-pools") {
    const pools = deps.cfg().proxyPools ?? {};
    const exits = deps.cfg().exits ?? {};
    const gw = deps.router().status();
    const usage: Record<string, number> = {};
    for (const i of deps.cfg().instances) {
      if (i.proxyPool && i.proxyPool !== "__none__") usage[i.proxyPool] = (usage[i.proxyPool] ?? 0) + 1;
    }
    return json(200, {
      pools: Object.fromEntries(Object.entries(pools).map(([name, p]) => [name, {
        exits: p.exits ?? [],
        isActive: p.isActive !== false,
        strategy: p.strategy ?? "random",
        retryAttempts: p.retryAttempts ?? 1,
        noProxy: p.noProxy ?? "",
        bound: usage[name] ?? 0,
        worker: p.worker === true,
        members: (p.exits ?? []).map(ex => ({
          name: ex,
          url: exits[ex]?.url ?? "",
          isActive: exits[ex]?.isActive !== false,
          health: gw.exitHealth[ex] ?? null,
          meta: getAllExitMeta()[ex] ?? null,
        })),
      }])),
    });
  }

  if (path === "/api/proxy-pool/sync-mihomo") {
    try {
      const raw = readConfigFile();
      const s = raw["mihomoSync"] ?? {};
      return json(200, { mode: s.mode ?? "file", path: s.path ?? "/etc/mihomo/config.yaml", url: s.url ?? "", controller: s.controller ?? "", secret: s.secret ? "******" : "", host: s.host ?? "127.0.0.1", prefix: s.prefix ?? "", overwrite: s.overwrite === true });
    } catch (e) {
      // 读不出来 ≠ 没配置过。以前这里回 200 + 一份默认值，前端看不出区别
      return json(500, { error: "config.json 读不出来", detail: String(e).slice(0, 240) });
    }
  }

  // ── mihomo 控制面：节点层连通性（只读 + 手动刷新） ──
  // 出口层/额度层仍归 myrelay；这里只回答「订阅里哪些节点还活着、延迟多少」。
  /** 要生成 worker 的订阅 = 全部 HTTP 订阅 - 出口 listener 用到的订阅 */
  const pickWorkerProviders = async (configPath: string, conn: MihomoConn): Promise<string[]> => {
    const cfgText = readFileSync(configPath, "utf8");
    const cfg = Bun.YAML.parse(cfgText) as any;
    const usedByExits = new Set<string>();
    for (const l of (cfg.listeners ?? [])) {
      if (l?.name === "worker") continue;
      const g = (cfg["proxy-groups"] ?? []).find((x: any) => x?.name === l?.proxy);
      for (const u of (g?.use ?? [])) usedByExits.add(String(u));
    }
    const res = await fetch(`${controllerBase(conn.controller)}/providers/proxies`, {
      headers: { accept: "application/json", ...(conn.secret ? { authorization: `Bearer ${conn.secret}` } : {}) },
    });
    if (!res.ok) throw new Error(`mihomo /providers/proxies HTTP ${res.status}`);
    const data = (await res.json()) as any;
    const all = Object.entries<any>(data?.providers ?? {})
      .filter(([n, p]) => p?.vehicleType === "HTTP" && !usedByExits.has(n))
      .map(([n]) => n);
    return all;
  };

  const mihomoConn = (): MihomoConn => {
    const s = readConfigFile()["mihomoSync"] ?? {};
    return { controller: s.controller ?? "127.0.0.1:9090", secret: s.secret ?? "" };
  };

  if (path === "/api/mihomo/status") {
    try {
      const conn = mihomoConn();
      const providers = await listMihomoProviders(conn);
      return json(200, { ok: true, controller: conn.controller, providers });
    } catch (e) { return json(502, { ok: false, error: String(e).slice(0, 200) }); }
  }

  if (path === "/api/mihomo/providers") {
    try {
      const conn = mihomoConn();
      return json(200, { ok: true, providers: await listMihomoProviders(conn) });
    } catch (e) { return json(502, { error: String(e).slice(0, 200) }); }
  }

  if (path === "/api/mihomo/nodes") {
    try {
      const conn = mihomoConn();
      const provider = url.searchParams.get("provider") || undefined;
      const aliveRaw = url.searchParams.get("alive");
      const alive = aliveRaw === null ? undefined : (aliveRaw === "1" || aliveRaw === "true");
      const q = url.searchParams.get("q") || undefined;
      const maxDelayRaw = url.searchParams.get("maxDelay");
      const maxDelayNum = maxDelayRaw ? Number(maxDelayRaw) : NaN;
      const maxDelay = Number.isFinite(maxDelayNum) ? maxDelayNum : undefined;
      const nodes = await listMihomoNodes(conn, { provider, alive, q, maxDelay });
      return json(200, { ok: true, nodes, total: nodes.length });
    } catch (e) { return json(502, { error: String(e).slice(0, 200) }); }
  }

  if (req.method === "POST" && path === "/api/mihomo/healthcheck") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const name = String(body.provider ?? "").trim();
    if (!name) return json(400, { error: "provider required" });
    try { await healthCheckProvider(mihomoConn(), name); return json(200, { ok: true, provider: name }); }
    catch (e) { return json(502, { error: String(e).slice(0, 200) }); }
  }

  // ── IN-USER worker：生成 / 状态 ──
  if (path === "/api/mihomo/worker") {
    try {
      const wmPath = join(projectRoot(), "worker-map.json");
      const wm = existsSync(wmPath) ? JSON.parse(readFileSync(wmPath, "utf8")) : null;
      const byProvider: Record<string, number> = {};
      for (const n of (wm?.nodes ?? [])) byProvider[n.provider] = (byProvider[n.provider] ?? 0) + 1;
      return json(200, {
        ok: true,
        port: wm?.port ?? null,
        users: wm?.nodes?.length ?? 0,
        updatedAt: wm?.updatedAt ?? null,
        providers: byProvider,
        mapPath: wmPath,
      });
    } catch (e) { return json(500, { error: String(e).slice(0, 200) }); }
  }

  if (req.method === "POST" && path === "/api/mihomo/worker/sync") {
    let body: any = {};
    try { body = await req.json(); } catch { /* 允许空 body */ }
    try {
      const s = readConfigFile()["mihomoSync"] ?? {};
      const configPath = String(s.path ?? "/etc/mihomo/config.yaml");
      const conn = mihomoConn();
      const { genWorker, reloadMihomo } = await import("../worker-gen.ts");

      // 要生成 worker 的订阅：默认 = 全部 HTTP 订阅 - 出口（listener）用到的订阅
      const r = await genWorker({
        configPath,
        controller: conn.controller,
        secret: conn.secret,
        providers: Array.isArray(body.providers) ? body.providers.map(String) : await pickWorkerProviders(configPath, conn),
        port: body.port ? Number(body.port) : undefined,
        password: body.password ? String(body.password) : undefined,
      });
      await reloadMihomo(conn.controller, conn.secret, configPath);
      deps.reloadRuntime();
      return json(200, { ok: true, ...r });
    } catch (e) { return json(500, { error: String(e).slice(0, 300) }); }
  }

  if (req.method === "POST" && path === "/api/mihomo/reload") {
    try {
      const s = readConfigFile()["mihomoSync"] ?? {};
      await reloadMihomoConfig(mihomoConn(), s.path ?? "/etc/mihomo/config.yaml");
      return json(200, { ok: true });
    } catch (e) { return json(502, { error: String(e).slice(0, 200) }); }
  }

  if (path === "/api/logs") {
    const fileParam = url.searchParams.get("file") || "requests";
    // 以前未知 file 会静默回退成 requests：传 file=errors 看到的是请求日志，
    // 面板标签与实际内容对不上。宁可报错。
    if (fileParam !== "requests" && fileParam !== "system") {
      return json(400, { error: `unknown log file: ${fileParam}（只有 requests / system）` });
    }
    const file: "requests" | "system" = fileParam;
    // 上限与面板输入框一致（之前后端 clamp 2000、前端允许 5000，超了静默变少）
    const lines = Math.min(5000, Math.max(1, Number(url.searchParams.get("lines") ?? 200)));
    const startDate = url.searchParams.get("start");
    const endDate = url.searchParams.get("end");
    /** `YYYY-MM-DD` 按**本机时区**解析。以前拼 "T00:00:00.000Z" 当成 UTC，
     *  非 UTC 机器上选「今天」会漏掉当天前几小时（或混进前一天）的日志。 */
    const dayStart = (s: string): number => {
      const [y, m, d] = s.split("-").map(Number);
      return new Date(y, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0).getTime();
    };
    const dayEnd = (s: string): number => {
      const [y, m, d] = s.split("-").map(Number);
      return new Date(y, (m ?? 1) - 1, d ?? 1, 23, 59, 59, 999).getTime();
    };
    if (startDate || endDate) {
      const startMs = startDate ? dayStart(startDate) : 0;
      const endMs = endDate ? dayEnd(endDate) : Date.now();
      if (Number.isNaN(startMs) || Number.isNaN(endMs)) return json(400, { error: "invalid date（要 YYYY-MM-DD）" });
      const filtered = readLogByDate(file, startMs, endMs);
      return json(200, { file: `${file}.log`, dir: getLogDir(), lines: filtered, truncated: false, level: getLogLevel() });
    }
    // dir 是实际生效的目录：面板标题要显示真路径，而不是写死的 logs/
    return json(200, { ...readLogTail(file, lines), file: `${file}.log`, dir: getLogDir(), level: getLogLevel() });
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
      await updateConfigFile((raw: any) => {
        raw.logLevel = level;
        return { raw };
      });
      // reloadRuntime 会重新读盘、整体替换 liveCfg，并应用新的 logLevel
      deps.reloadRuntime();
      return json(200, { ok: true, level });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }

  if (req.method === "GET" && path === "/api/config/bind") {
    try {
      const raw = readConfigFile();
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
      const res = await updateConfigFile((raw: any) => {
        raw.bind = bind;
        raw.port = port;
        return { raw };
      });
      return json(200, { ok: true, bind, port, note: "重启服务后生效" });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }

  if (req.method === "GET" && path === "/api/config/log-path") {
    try {
      const raw = readConfigFile();
      // dir 是真正生效的绝对目录（相对路径按项目根展开）
      return json(200, { ok: true, path: raw.logPath || "logs", dir: getLogDir() });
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
      const res = await updateConfigFile((raw: any) => {
        raw.logPath = newPath;
        return { raw };
      });
      setLogPath(newPath);
      deps.reloadRuntime(); // 让 liveCfg.logPath 与运行时一致（否则重启又回到默认目录）
      return json(200, { ok: true, path: newPath, dir: getLogDir() });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }

  if (req.method === "GET" && path === "/api/daily-test") {
    // 每日任务现状：全局默认 + 每个模板的生效调度 / 上次跑的时间与结果
    const cfg = deps.cfg();
    const st = deps.dailyTest?.status() ?? { templates: {}, running: false };
    return json(200, { ok: true, global: cfg.dailyTest, ...st });
  }

  if (req.method === "POST" && path === "/api/template/daily-test") {
    // body: { template, enabled?, hour?, minute?, concurrency?, prompt? } —— 写模板级覆盖项
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const name = String(body.template ?? "").trim();
    if (!name) return json(400, { error: "template name required" });
    try {
      const res = await updateConfigFile((raw: any) => {
        raw.templates = raw.templates ?? {};
        if (!raw.templates[name]) return json(404, { error: "template not found: " + name });
        const cur = raw.templates[name].dailyTest ?? {};
        raw.templates[name].dailyTest = {
          ...cur,
          ...(body.enabled !== undefined ? { enabled: !!body.enabled } : {}),
          ...(body.hour !== undefined ? { hour: Number(body.hour) } : {}),
          ...(body.minute !== undefined ? { minute: Number(body.minute) } : {}),
          ...(body.concurrency !== undefined ? { concurrency: Number(body.concurrency) } : {}),
          ...(body.prompt !== undefined ? { prompt: String(body.prompt) } : {}),
        };
        return { raw, saved: raw.templates[name].dailyTest };
      });
      if (res instanceof Response) return res;
      deps.reloadRuntime();
      const sched = deps.dailyTest?.status().templates?.[name]?.schedule ?? null;
      logSystem("daily_test_config", `template=${name} ${JSON.stringify(res.saved)}`, "info");
      return json(200, { ok: true, template: name, saved: res.saved, schedule: sched });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }

  if (req.method === "POST" && path === "/api/daily-test/run") {
    // 立即跑一次（面板按钮）：与定时任务走同一条路径
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const name = String(body.template ?? "").trim();
    if (!name) return json(400, { error: "template required" });
    if (!deps.dailyTest) return json(501, { error: "daily test scheduler not wired" });
    try {
      const summary = await deps.dailyTest.runNow(name);
      return json(200, { ok: true, summary });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 160) });
    }
  }

  if (req.method === "POST" && path === "/api/template/cooldown") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const tplName = String(body.template ?? "").trim();
    if (!tplName) return json(400, { error: "template name required" });
    try {
      const res = await updateConfigFile((raw: any) => {
        raw.templates = raw.templates ?? {};
        if (!raw.templates[tplName]) return json(404, { error: "template not found: " + tplName });
        if (body.cooldownMs !== undefined) raw.templates[tplName].cooldownMs = +body.cooldownMs;
        if (body.quotaCooldownMs !== undefined) raw.templates[tplName].quotaCooldownMs = +body.quotaCooldownMs;
        if (body.cooldownStrategy !== undefined) raw.templates[tplName].cooldownStrategy = body.cooldownStrategy;
        return { raw };
      });
      if (res instanceof Response) return res;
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
      const res = await updateConfigFile((raw: any) => {
        if (body.cooldownMs !== undefined) raw.cooldownMs = +body.cooldownMs;
        if (body.quotaCooldownMs !== undefined) raw.quotaCooldownMs = +body.quotaCooldownMs;
        if (body.cooldownStrategy !== undefined) raw.cooldownStrategy = body.cooldownStrategy;
        if (body.cooldownMaxMs !== undefined) raw.cooldownMaxMs = +body.cooldownMaxMs;
        if (body.cooldownRules !== undefined) raw.cooldownRules = normalizeCooldownRules(body.cooldownRules);
        return { raw };
      });
      // 热更新网关：reloadRuntime 内部会 loadConfig() 重新读盘并替换 liveCfg
      deps.reloadRuntime();
      return json(200, { ok: true });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }

  if (req.method === "POST" && path === "/api/instance/cooldown") {
    // 把一批「失败结果」喂给现有冷却机制（规则链决定时长），不写配置、不记统计。
    // body: { results: [{ id, status, error? }] } 或 { ids: [...], status, error? }
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const rows: Array<{ id: string; status: number; error?: string }> = Array.isArray(body.results)
      ? body.results.map((r: any) => ({ id: String(r?.id ?? ""), status: Number(r?.status) || 0, error: r?.error ? String(r.error) : undefined }))
      : Array.isArray(body.ids)
        ? body.ids.map((id: any) => ({ id: String(id), status: Number(body.status) || 0, error: body.error ? String(body.error) : undefined }))
        : [];
    const list = rows.filter(r => r.id);
    if (!list.length) return json(400, { error: "results or ids required" });
    try {
      applyTestOutcomes(deps.router(), deps.cfg(), list.map(r => ({ id: r.id, ok: false, status: r.status, error: r.error })));
      logSystem("test_cooldown", `source=manual ids=${list.map(r => r.id).join(",")}`, "info");
      const health = deps.router().status().health;
      const applied = list.map(r => ({
        id: r.id,
        status: r.status,
        cooldownLeftMs: health[r.id]?.cooldownLeftMs ?? 0,
        banned: !!health[r.id]?.banned,
      }));
      return json(200, { ok: true, count: applied.length, applied, note: "已按冷却规则处理" });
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
      const res = await updateConfigFile((raw: any) => {
        const inst = (raw.instances ?? []).find((i: any) => i.id === instanceId);
        if (!inst) return json(404, { error: "instance not found: " + instanceId });
        inst.banned = false;
        delete inst.banRule;
        return { raw };
      });
      if (res instanceof Response) return res;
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

  // ---- 出口（Exit）：1:1 连接串 ----
  if (req.method === "POST" && ["/api/exit/save", "/api/exit/delete", "/api/exit/test", "/api/exit/import"].includes(path)) {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const cfgNow = deps.cfg();
    const exits = cfgNow.exits ?? {};

    if (path === "/api/exit/test") {
      const { testProxy } = await import("../net.ts");
      const name = String(body.name ?? "").trim();
      const raw = name
        ? (exits[name]?.url ?? "")
        : String(body.url ?? "").trim();
      const url = isLocalProxy(raw) ? "" : raw;
      const res = await testProxy(url, body.ipFamily ?? "auto");
      if (name) recordExitTest(name, res.ok === true, res.ip);
      return json(200, res);
    }

    if (path === "/api/exit/delete") {
      const name = String(body.name ?? "").trim();
      if (!name) return json(400, { error: "exit name required" });
      try {
          const res = await updateConfigFile((raw: any) => {
            const exMap = raw.exits ?? {};
            // 兼容旧格式：若同名出口仍在旧 proxyPools 单值里，也算存在
            const legacy = raw.proxyPools?.[name] && !Array.isArray(raw.proxyPools[name].exits);
            if (!exMap[name] && !legacy) return json(404, { error: "exit not found: " + name });
            const poolRefs = Object.entries(raw.proxyPools ?? {})
              .filter(([, p]: [string, any]) => Array.isArray(p?.exits) && p.exits.includes(name)).map(([k]) => k);
            if (poolRefs.length) return json(409, { error: "exit in use by pools", pools: poolRefs, hint: `还有代理池在用「${name}」：${poolRefs.join("、")}，先从池里移除再删` });
            const instRefs = (raw.instances ?? []).filter((i: any) =>
              i?.exit === name || (i?.proxyPool === name && !Array.isArray(raw.proxyPools?.[name]?.exits))).length;
            if (instRefs > 0) return json(409, { error: "exit in use", bound: instRefs, hint: `还有 ${instRefs} 个实例绑定「${name}」，先改掉它们再删` });
            if (exMap[name]) delete exMap[name];
            if (legacy) delete raw.proxyPools[name];
            forgetExit(name);
            return { raw };
          });
          if (res instanceof Response) return res;
          logSystem("exit_delete", `exit=${name}`);
          deps.reloadRuntime();
          return json(200, { ok: true, name });
        } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
    }

    if (path === "/api/exit/save") {
      try {
        const res = await updateConfigFile((raw: any) => {
          const name = String(body.name ?? "").trim();
          if (!name) return json(400, { error: "exit name required" });
          const newUrl = String(body.url ?? "").trim();
          if (!newUrl) return json(400, { error: "url required" });
          raw.exits = raw.exits ?? {};
          // 若同名仍在旧 proxyPools 单值里，迁移到 exits
          if (raw.proxyPools?.[name] && !Array.isArray(raw.proxyPools[name].exits)) {
            delete raw.proxyPools[name];
          }
          const old = raw.exits[name] ?? {};
          raw.exits[name] = {
            url: newUrl,
            type: ["http", "socks5", "ech", "local"].includes(String(body.type)) ? body.type : undefined,
            isActive: body.isActive === undefined ? (old.isActive !== false) : body.isActive === true,
            noProxy: body.noProxy !== undefined ? String(body.noProxy) : (old.noProxy ?? ""),
          };
          if (!raw.exits[name].type) delete raw.exits[name].type;
          return { raw, name };
        });
        if (res instanceof Response) return res;
        logSystem("exit_save", `exit=${body.name}`);
        deps.reloadRuntime();
        return json(200, { ok: true, name: res.name });
      } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
    }

    if (path === "/api/exit/import") {
      try {
        const { parseProxyBatch } = await import("../net.ts");
        const prefix = String(body.prefix ?? "exit").trim() || "exit";
        const scheme = String(body.scheme ?? "http");
        const lines = parseProxyBatch(String(body.text ?? ""), scheme);
        if (!lines.length) return json(400, { error: "no proxies" });
        const res = await updateConfigFile((raw: any) => {
          raw.exits = raw.exits ?? {};
          let created = 0;
          lines.forEach((u, idx) => {
            const ename = lines.length === 1 && !body.prefix ? prefix : `${prefix}-${idx + 1}`;
            if (raw.exits[ename]) return;
            raw.exits[ename] = { url: u, isActive: true, noProxy: "" };
            created++;
          });
          return { raw, created };
        });
        if (res instanceof Response) return res;
        logSystem("exit_import", `prefix=${prefix} created=${res.created}`);
        deps.reloadRuntime();
        return json(200, { ok: true, prefix, created: res.created, total: lines.length });
      } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
    }
  }

  // ---- 代理池（Pool）：一批出口 + 内部测试 ----
  if (req.method === "POST" && path === "/api/proxy-pool/test-all") {
    let body: any = {};
    try { body = await req.json(); } catch { /* 允许空 body */ }
    const wantStream = body?.stream === true;
    const cfg = deps.cfg();
    const exits = cfg.exits ?? {};
    const names = Object.keys(exits);
    const gw = deps.router().gateway;
    const results: Record<string, { ok: boolean; latencyMs?: number; error?: string }> = {};
    const probeOne = async (n: string) => {
      const ex = exits[n];
      const url = ex && !isLocalProxy(ex.url) ? ex.url.trim() : "";
      const r = await probeAlive(url);
      if (r.ok) gw.exitOk(n); else gw.exitFail(n);
      results[n] = r;
      return r;
    };
    if (wantStream) {
      return sseStream(async (emit) => {
        emit({ type: "start", total: names.length });
        for (const n of names) {
          const r = await probeOne(n);
          emit({ type: "result", name: n, ...r });
        }
        emit({ type: "done", total: names.length, reachable: names.filter(n => results[n].ok).length });
      });
    }
    for (const n of names) await probeOne(n);
    return json(200, { ok: true, total: names.length, reachable: names.filter(n => results[n].ok).length, results });
  }

  if (req.method === "POST" && path === "/api/proxy-pool/test-connectivity") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const poolName = String(body.pool ?? "").trim();
    const cfg = deps.cfg();
    const pool = cfg.proxyPools?.[poolName];
    if (!pool) return json(404, { error: "pool not found: " + poolName });
    const exits = cfg.exits ?? {};
    const gw = deps.router().gateway;
    const names = (pool.exits ?? []).filter(n => exits[n]);
    const runAll = async (emit?: (ev: Record<string, any>) => void | Promise<void>) => {
      const results: Record<string, { ok: boolean; latencyMs?: number; error?: string }> = {};
      emit?.({ type: "start", pool: poolName, total: names.length });
      for (const n of names) {
        const ex = exits[n];
        const url = !isLocalProxy(ex.url) ? ex.url.trim() : "";
        const r = await probeAlive(url);
        if (r.ok) gw.exitOk(n); else gw.exitFail(n);
        results[n] = r;
        await emit?.({ type: "result", name: n, ...r });
      }
      const reachable = names.filter(n => results[n].ok).length;
      await emit?.({ type: "done", pool: poolName, total: names.length, reachable, results });
      return { ok: true, total: names.length, reachable, results };
    };
    if (body.stream === true) return sseStream(async (emit) => { await runAll(emit); });
    const done = await runAll();
    return json(200, done);
  }

  if (req.method === "POST" && path === "/api/proxy-pool/test-instance") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const poolName = String(body.pool ?? "").trim();
    const instanceId = String(body.instanceId ?? "").trim();
    const cfg = deps.cfg();
    const pool = cfg.proxyPools?.[poolName];
    if (!pool) return json(404, { error: "pool not found: " + poolName });
    const inst = cfg.instances.find(i => i.id === instanceId);
    if (!inst) return json(404, { error: "instance not found: " + instanceId });
    const tpl = cfg.templates?.[inst.template];
    const rtTpl = deps.router().templates.get(inst.template);
    if (!tpl || !rtTpl) return json(400, { error: `template not ready: ${inst.template}` });
    const exits = cfg.exits ?? {};
    const gw = deps.router().gateway;
    const router = deps.router();
    const allNames = (pool.exits ?? []).filter(n => exits[n] && exits[n].isActive !== false);
    // 先过连通性筛：连通性冷却中的出口跳过（不让已判死的出口浪费真实请求）
    const names = allNames.filter(n => gw.exitHealthy(n));
    const skipped = allNames.filter(n => !gw.exitHealthy(n));
    const model = pickTestModel(tpl, inst, body.model);
    const prompt = String(body.prompt ?? "").trim() || (cfg.testPrompt?.trim() ? cfg.testPrompt : "请只回复：OK");
    const results: Record<string, any> = {};
    const runAll = async (emit?: (ev: Record<string, any>) => void | Promise<void>) => {
      await emit?.({ type: "start", pool: poolName, instanceId, model, total: names.length, skipped });
      await runWithConcurrency(names, Math.max(1, Math.min(6, Number(body.concurrency) || 3)), async (exitName) => {
        // 强制走该出口（silent，不污染真实统计）
        const testInst = { ...inst, proxyPool: poolName } as any;
        let r: any;
        try {
          r = await runChatTest(router, rtTpl, testInst, model, prompt, 64, { forceExit: exitName });
        } catch (e) {
          r = { ok: false, status: 0, error: String(e).slice(0, 200), transport: true };
        }
        if (r.ok) {
          gw.exitOk(exitName);
          gw.pairOk(inst.id, exitName);
        } else if (r.transport === true || r.status === 0) {
          gw.exitFail(exitName);
        } else {
          gw.pairFail(inst.id, exitName, Number(r.status) || 0, cfg.instances, cfg.templates, r.error, undefined);
        }
        results[exitName] = { ok: r.ok, status: r.status, elapsedMs: r.elapsedMs, error: r.error, transport: r.transport === true };
        await emit?.({ type: "result", name: exitName, ...results[exitName] });
      });
      const okCount = names.filter(n => results[n]?.ok).length;
      await emit?.({ type: "done", pool: poolName, instanceId, total: names.length, usable: okCount, skipped, results });
      return { ok: true, pool: poolName, instanceId, total: names.length, usable: okCount, skipped, results };
    };
    if (body.stream === true) return sseStream(async (emit) => { await runAll(emit); });
    return json(200, await runAll());
  }

  if (req.method === "POST" && ["/api/proxy-pool/save", "/api/proxy-pool/delete", "/api/proxy-pool/inject", "/api/proxy-pool/test"].includes(path)) {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }

    if (path === "/api/proxy-pool/test") {
      const { testProxy } = await import("../net.ts");
      const raw = String(body.proxyUrl ?? "").trim();
      const url = isLocalProxy(raw) ? "" : raw;
      const r = await testProxy(url, body.ipFamily ?? "auto");
      return json(200, r);
    }

    try {
      const name = String(body.name ?? "").trim();
      if (path === "/api/proxy-pool/save" && !name) return json(400, { error: "pool name required" });
      if (path === "/api/proxy-pool/inject" && !name) return json(400, { error: "pool name required" });
      if (path === "/api/proxy-pool/delete") {
        const res = await updateConfigFile((raw: any) => {
          if (!raw.proxyPools?.[name]) return json(404, { error: "pool not found: " + name });
          const bound = (raw.instances ?? []).filter((i: any) => i?.proxyPool === name).length;
          if (bound > 0) return json(409, { error: "pool in use", bound, hint: `还有 ${bound} 个实例在用「${name}」，先改掉它们再删` });
          delete raw.proxyPools[name];
          return { raw };
        });
        if (res instanceof Response) return res;
        logSystem("pool_delete", `pool=${name}`);
        deps.reloadRuntime();
        return json(200, { ok: true, name });
      }
      if (path === "/api/proxy-pool/save") {
        const res = await updateConfigFile((raw: any) => {
          raw.exits = raw.exits ?? {};
          raw.proxyPools = raw.proxyPools ?? {};
          // 新格式：exits 引用出口名；校验存在
          const exitsList: string[] | undefined = Array.isArray(body.exits)
            ? ([...new Set((body.exits as any[]).map((x: any) => String(x).trim()).filter(Boolean))] as string[])
            : undefined;
          if (exitsList) {
            const missing = exitsList.filter((n: string) => !raw.exits[n] && !(raw.proxyPools[n] && !Array.isArray(raw.proxyPools[n].exits)));
            if (missing.length) return json(400, { error: "unknown exits", missing });
          }
          const old = raw.proxyPools[name] ?? {};
          const retry = Number(body.retryAttempts);
          raw.proxyPools[name] = {
            exits: exitsList ?? (old.exits ?? []),
            isActive: body.isActive === undefined ? (old.isActive !== false) : body.isActive === true,
            strategy: body.strategy === "round-robin" ? "round-robin" : (body.strategy === "random" ? "random" : (old.strategy ?? "random")),
            retryAttempts: Number.isFinite(retry) && retry >= 0 && retry <= 5 ? Math.floor(retry) : (old.retryAttempts ?? 1),
            noProxy: body.noProxy !== undefined ? String(body.noProxy) : (old.noProxy ?? ""),
          };
          // 如果是旧单值格式同名池被升级成池，注意不要把旧单值丢了 —— 已被 normalizeExits 当作出口；这里保留在 exits 里
          return { raw, name };
        });
        if (res instanceof Response) return res;
        logSystem("pool_save", `pool=${name}`);
        deps.reloadRuntime();
        return json(200, { ok: true, name });
      }
      if (path === "/api/proxy-pool/inject") {
        const { parseProxyBatch } = await import("../net.ts");
        const res = await updateConfigFile((raw: any) => {
          raw.exits = raw.exits ?? {};
          raw.proxyPools = raw.proxyPools ?? {};
          if (!raw.proxyPools[name] || !Array.isArray(raw.proxyPools[name].exits)) {
            if (!raw.proxyPools[name]) return json(404, { error: "pool not found: " + name });
            // 旧格式升级：旧 proxyUrl 变为同名出口 + 池里引用它
            const oldUrl = String(raw.proxyPools[name].proxyUrl ?? "").trim() || "本机";
            raw.exits[name] = raw.exits[name] ?? { url: oldUrl, isActive: true, noProxy: "" };
            raw.proxyPools[name] = { exits: [name], isActive: raw.proxyPools[name].isActive !== false, strategy: "random", retryAttempts: 1, noProxy: raw.proxyPools[name].noProxy ?? "" };
          }
          const pool = raw.proxyPools[name];
          const addNames: string[] = [];
          if (Array.isArray(body.exits)) {
            for (const x of body.exits) {
              const n = String(x).trim();
              if (!n) continue;
              if (!raw.exits[n]) continue;
              addNames.push(n);
            }
          }
          // 粘 URL 批量 inject：自动创建出口（<pool>-e<N>）并加入池
          const scheme = String(body.scheme ?? "http");
          const urls = parseProxyBatch(String(body.urls ?? ""), scheme);
          let created = 0;
          for (const u of urls) {
            let n = `${name}-e${created + 1}`;
            while (raw.exits[n]) n = `${name}-e${created + 1}-${Math.random().toString(36).slice(2, 6)}`;
            raw.exits[n] = { url: u, isActive: true, noProxy: "" };
            addNames.push(n);
            created++;
          }
          pool.exits = [...new Set([...(pool.exits ?? []), ...addNames])];
          return { raw, added: addNames.length, created };
        });
        if (res instanceof Response) return res;
        logSystem("pool_inject", `pool=${name} added=${res.added}`);
        deps.reloadRuntime();
        return json(200, { ok: true, name, added: res.added, created: res.created });
      }
      return json(400, { error: "unknown action" });
    } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
  }

  // 把某个池应用到所选模板的实例（面板 UI 操作，不用逐实例改配置）
  if (req.method === "POST" && path === "/api/proxy-pool/apply") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    try {
      const res = await updateConfigFile((raw: any) => {
        const pool = String(body.pool ?? "").trim();
        if (!pool || !raw.proxyPools?.[pool]) return json(400, { error: "pool not found" });
        const wanted = new Set(
          (Array.isArray(body.templates) ? body.templates : []).map((t: any) => String(t).trim()).filter(Boolean),
        );
        const instances = Array.isArray(raw.instances) ? raw.instances : [];
        let applied = 0;
        for (const inst of instances) {
          if (wanted.has(String(inst?.template ?? ""))) { inst.proxyPool = pool; delete inst.exit; applied++; }
        }
        return { raw, pool, applied };
      });
      if (res instanceof Response) return res;
      deps.reloadRuntime();
      return json(200, { ok: true, pool: res.pool, applied: res.applied });
    } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
  }

  // 同步 mihomo → 出口列表（listeners → exit，1:1）。可选 body.pool 把新建出口注入该池。
  if (req.method === "POST" && path === "/api/proxy-pool/sync-mihomo") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    logSystem("mihomo_sync", `mode=${body.mode ?? "unknown"}`);
    const SYNC_KEY = "mihomoSync";
    try {
      const raw = readConfigFile();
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
      if (!["file", "url"].includes(syncCfg.mode)) return json(400, { error: "mode must be file | url" });

      let listeners: { name: string; port: number; proxy: string }[] = [];
      if (syncCfg.mode === "file") {
        if (!existsSync(syncCfg.path)) return json(400, { error: `文件不存在: ${syncCfg.path}` });
        const ext = extname(syncCfg.path).toLowerCase();
        if (ext !== ".yaml" && ext !== ".yml") return json(400, { error: "只支持 .yaml/.yml 配置" });
        const st = statSync(syncCfg.path);
        if (st.size > 4 * 1024 * 1024) return json(400, { error: "配置文件过大（>4MB）" });
        listeners = parseMihomoListeners(readFileSync(syncCfg.path, "utf8"));
      } else {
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

      raw.exits = raw.exits ?? {};
      const createdNames: string[] = [];
      let created = 0, updated = 0, unchanged = 0;
      for (const l of listeners) {
        const nodeName = String(l.proxy ?? "").trim() || String(l.name ?? "").trim();
        if (!nodeName || !l.port) continue;
        const ename = sanitizePoolName(syncCfg.prefix ? `${syncCfg.prefix}${nodeName}` : nodeName);
        const url = `http://${host}:${l.port}`;
        const exit = { url, type: "http", isActive: true, noProxy: "" };
        const old = raw.exits[ename];
        if (old && !syncCfg.overwrite) { unchanged++; createdNames.push(ename); continue; }
        if (old) { updated++; Object.assign(old, exit); createdNames.push(ename); }
        else { created++; raw.exits[ename] = exit; createdNames.push(ename); }
      }
      let poolName = String(body.pool ?? "").trim();
      if (poolName) {
        raw.proxyPools = raw.proxyPools ?? {};
        if (!raw.proxyPools[poolName] || !Array.isArray(raw.proxyPools[poolName].exits)) {
          raw.proxyPools[poolName] = { exits: [], isActive: true, strategy: "random", retryAttempts: 1, noProxy: "" };
        }
        raw.proxyPools[poolName].exits = [...new Set([...(raw.proxyPools[poolName].exits ?? []), ...createdNames])];
      }
      raw[SYNC_KEY] = syncCfg;
      writeConfigFile(raw);
      deps.reloadRuntime();
      return json(200, { ok: true, created, updated, unchanged, total: listeners.length, exits: Object.keys(raw.exits).length, pooled: poolName || undefined, mode: syncCfg.mode });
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

    let proxyUrl = body.proxyUrl ? String(body.proxyUrl) : undefined;
    if (body.egress) {
      const e = String(body.egress);
      const instForPick = {
        ...probeInst,
        exit: deps.cfg().exits?.[e] ? e : undefined,
        proxyPool: deps.cfg().proxyPools?.[e] ? e : undefined,
      };
      proxyUrl = egressProxyForInstance(deps.cfg(), deps.router(), instForPick) || undefined;
    }
    const ipFamily = body.ipFamily === "ipv4" || body.ipFamily === "ipv6" ? body.ipFamily : "auto";
    return json(200, await probeUpstream(tpl, probeInst, proxyUrl, { ipFamily }));
  }


  if (req.method === "POST" && path === "/api/models/probe-all") {
    // 批量探测模板下所有实例（模型清单 /models）。
    // stream:true → SSE 逐条返回（前端边测边看）；否则一次性返回（脚本/兼容）。
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const tplFilter = String(body.template ?? "").trim();
    const wantStream = body.stream === true;
    const targets = deps.cfg().instances.filter(i => !tplFilter || i.template === tplFilter);
    const results: Record<string, { ok: boolean; url: string; count?: number; error?: string; status?: number; unsupported?: boolean; elapsedMs?: number }> = {};
    // 手动点「一键测试」才跑。并发 4 路，但每个请求前随机等 200~1500ms，
    // 避免所有请求同一时刻齐发把上游打挂。失败就是失败，不重试、不掩盖。
    const CONCURRENCY = 4;
    const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
    const runAll = async (onResult?: (id: string, r: (typeof results)[string]) => void) => {
      await runWithConcurrency(targets, CONCURRENCY, async (inst) => {
        const tpl = deps.cfg().templates[inst.template];
        if (!tpl) {
          const r = { ok: false, url: "", error: `未知模板：${inst.template}` };
          results[inst.id] = r;
          onResult?.(inst.id, r);
          return;
        }
        // 出口：单出口 / 池内挑一个可用出口 / 内联代理串；空 = 直连
        const proxyUrl = egressProxyForInstance(deps.cfg(), deps.router(), inst) || undefined;
        await sleep(200 + Math.floor(Math.random() * 1300));
        const r = await probeUpstream(tpl, inst, proxyUrl);
        // 批量只要「通不通 + 模型数 + 耗时」，不带完整模型清单（响应体小得多）
        const item = { ok: r.ok, url: r.url, count: r.count, error: r.error, status: r.status, unsupported: r.unsupported, elapsedMs: r.elapsedMs };
        results[inst.id] = item;
        onResult?.(inst.id, item);
      });
    };

    if (wantStream) {
      return sseStream(async (emit) => {
        emit({ type: "start", total: targets.length });
        await runAll((instanceId, r) => emit({ type: "result", instanceId, ...r }));
        emit({ type: "done", total: targets.length, reachable: targets.filter(i => results[i.id]?.ok).length });
      });
    }
    await runAll();
    const reachable = targets.filter(i => results[i.id]?.ok).length;
    return json(200, { ok: true, total: targets.length, reachable, results });
  }

  if (req.method === "POST" && path === "/api/models/test-all") {
    // 一键测试示例：对模板下每个实例**真实跑一次对话**（不只是问 /models 列清单）。
    // body: { template?, instanceId?, model?, prompt?, maxTokens?, onlyEnabled?, concurrency?, stream? }
    // 走真实转发链路，但 silent：不记统计、不触发冷却。
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const tplFilter = String(body.template ?? "").trim();
    const instFilter = String(body.instanceId ?? "").trim();
    const onlyEnabled = body.onlyEnabled !== false;
    const prompt = typeof body.prompt === "string" && body.prompt.trim() ? body.prompt : "请只回复：OK";
    const maxTokens = Math.min(1024, Math.max(1, Number(body.maxTokens) || 64));
    const CONCURRENCY = Math.min(8, Math.max(1, Number(body.concurrency) || 3));
    const wantStream = body.stream === true;
    // 测试结果要不要喂给冷却机制（gateway.fail → 你的 cooldownRules）。
    // 默认 false：测试默认不打扰运行态；面板那个「不过就记冷却」勾上才生效。
    const recordCooldown = body.recordCooldown === true;
    const targets = deps.cfg().instances.filter(i =>
      (!tplFilter || i.template === tplFilter)
      && (!instFilter || i.id === instFilter)
      && (!onlyEnabled || i.enabled === true));

    const results: Record<string, { ok: boolean; status: number; elapsedMs: number; model: string; content: string; error: string; transport?: boolean; exitName?: string }> = {};
    const runAll = async (onResult?: (id: string, r: (typeof results)[string]) => void) => {
      await runWithConcurrency(targets, CONCURRENCY, async (inst) => {
        // 模型清单在 config 模板上，chat 在 router 模板上 —— 两个都要，别混用
        const cfgTpl = deps.cfg().templates[inst.template];
        const rtTpl = deps.router().templates.get(inst.template);
        if (!cfgTpl || !rtTpl) {
          const r = { ok: false, status: 0, elapsedMs: 0, model: "", content: "", error: `未知模板：${inst.template}` };
          results[inst.id] = r;
          onResult?.(inst.id, r);
          return;
        }
        const model = pickTestModel(cfgTpl, inst, body.model ? String(body.model) : undefined);
        const r = await runChatTest(deps.router(), rtTpl, inst, model, prompt, maxTokens);
        results[inst.id] = r;
        onResult?.(inst.id, r);
      });
    };

    if (wantStream) {
      return sseStream(async (emit) => {
        emit({ type: "start", total: targets.length, prompt, maxTokens, recordCooldown });
        // 批量时正文只回摘要：30 个实例各 4KB 正文会让 SSE 变胖，面板也只显示一两行
        await runAll((instanceId, r) => emit({ type: "result", instanceId, ...r, content: r.content.slice(0, 600) }));
        const okCount = targets.filter(i => results[i.id]?.ok).length;
        if (recordCooldown) {
          applyTestOutcomes(deps.router(), deps.cfg(),
            targets.map(i => ({ id: i.id, ok: !!results[i.id]?.ok, status: results[i.id]?.status ?? 0, error: results[i.id]?.error, exitName: results[i.id]?.exitName, transport: results[i.id]?.transport })));
          logSystem("test_cooldown", `source=test-all failed=${targets.filter(i => !results[i.id]?.ok).map(i => i.id).join(",") || "-"}`, "info");
        }
        emit({ type: "done", total: targets.length, ok: okCount, recordCooldown, health: deps.router().status().health });
      });
    }
    await runAll();
    const okCount = targets.filter(i => results[i.id]?.ok).length;
    if (recordCooldown) {
      applyTestOutcomes(deps.router(), deps.cfg(),
        targets.map(i => ({ id: i.id, ok: !!results[i.id]?.ok, status: results[i.id]?.status ?? 0, error: results[i.id]?.error, exitName: results[i.id]?.exitName, transport: results[i.id]?.transport })));
      logSystem("test_cooldown", `source=test-all failed=${targets.filter(i => !results[i.id]?.ok).map(i => i.id).join(",") || "-"}`, "info");
    }
    return json(200, { ok: true, total: targets.length, okCount, recordCooldown, health: deps.router().status().health, results });
  }

  if (req.method === "POST" && path === "/api/search/test-all") {
    // 一键测试示例（搜索）：每个实例真跑一次搜索，回命中数 + 耗时。
    // body: { template, query?, maxResults?, onlyEnabled?, stream? }
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    const providerId = String(body.template ?? "").trim();
    const provider = getSearchProvider(providerId);
    if (!provider) return json(400, { error: `unknown search provider: ${providerId}` });
    if (!deps.searchProbe) return json(501, { error: "searchProbe not wired" });
    const query = typeof body.query === "string" && body.query.trim() ? body.query : "myrelay";
    const onlyEnabled = body.onlyEnabled !== false;
    const wantStream = body.stream === true;
    const targets = deps.cfg().instances.filter(i => i.template === providerId && (!onlyEnabled || i.enabled === true));
    const results: Record<string, { ok: boolean; hits?: number; totalResults?: number | null; elapsedMs: number; error?: string }> = {};
    const searchProbe = deps.searchProbe;

    const runAll = async (onResult?: (id: string, r: (typeof results)[string]) => void) => {
      await runWithConcurrency(targets, 3, async (inst) => {
        const r = await searchProbe(inst, query);
        results[inst.id] = r;
        onResult?.(inst.id, r);
      });
    };

    if (wantStream) {
      return sseStream(async (emit) => {
        emit({ type: "start", total: targets.length, query });
        await runAll((instanceId, r) => emit({ type: "result", instanceId, ...r }));
        emit({ type: "done", total: targets.length, ok: targets.filter(i => results[i.id]?.ok).length });
      });
    }
    await runAll();
    return json(200, { ok: true, total: targets.length, okCount: targets.filter(i => results[i.id]?.ok).length, results });
  }

  if (path === "/api/test-prompt" && req.method === "POST") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    if (typeof body.prompt !== "string") return json(400, { error: "prompt must be a string" });
    try {
      const res = await updateConfigFile((raw: any) => {
        raw.testPrompt = body.prompt;
        return { raw };
      });
      deps.reloadRuntime();
      return json(200, { ok: true, prompt: res.raw.testPrompt, note: "已热重载生效" });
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
    if (!String(body.model ?? "").trim()) return json(400, { error: "model required" });
    const prompt = typeof body.prompt === "string" ? body.prompt : "Reply with OK";
    const maxTokens = Math.min(1024, Math.max(1, Number(body.maxTokens) || 64));
    const r = await runChatTest(deps.router(), tpl, inst, String(body.model), prompt, maxTokens);
    return json(200, { ...r, instanceId: inst.id });
  }


  if (req.method === "POST" && path === "/api/gateway/key") {
    // 设置/生成本站密钥。body: { action: "generate" | "set" | "clear", token?: string }
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    try {
      const res = await updateConfigFile((raw: any) => {
        const action = String(body.action ?? "set");
        if (action === "generate") {
        // 生成 sk-myrelay-<32 hex>
        const key = `sk-myrelay-${[...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, "0")).join("")}`;
        raw.token = key;
        delete raw.tokens;
        writeConfigFile(raw);
        deps.reloadRuntime();
        return json(200, { ok: true, token: key, note: "已热重载生效" });
        }
        if (action === "clear") {
        raw.token = "";
        delete raw.tokens;
        writeConfigFile(raw);
        deps.reloadRuntime();
        return json(200, { ok: true, token: "", note: "已关闭鉴权，已热重载生效" });
        }
        // set：只接受一个 token；本站密钥永远只有一个
        if (body.tokens !== undefined) return json(400, { error: "本站只支持一个密钥，请只传 token" });
        const token = String(body.token ?? "").trim();
        raw.token = token;
        delete raw.tokens;
        return { raw, token };
      });
      if (res instanceof Response) return res;
      deps.reloadRuntime();
      return json(200, { ok: true, token: res.token, note: "已热重载生效" });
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
    try {
      const res = await updateConfigFile((raw: any) => {
        const enabled = body.enabled === true;
        if (enabled) {
        const pwd = String(body.password ?? "");
        if (!pwd && !raw.panelPassword) return json(400, { error: "开启登录需先设置密码" });
        if (pwd) raw.panelPassword = pwd;
        }
        raw.panelLogin = enabled;
        return { raw, enabled };
      });
      if (res instanceof Response) return res;
      deps.reloadRuntime();
      deps.panelSessions().clear(); // 改密码/开关后强制重登
      return json(200, { ok: true, enabled: res.enabled, note: "已热重载生效" });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }


  // 自动检测升级开关（只检测、从不自动升级）。body: { enabled: boolean }
  if (req.method === "POST" && path === "/api/upgrade-check-toggle") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    try {
      const res = await updateConfigFile((raw: any) => {
        raw.autoCheckUpgrade = body.enabled === true;
        return { raw };
      });
      deps.reloadRuntime();
      return json(200, { ok: true, enabled: res.raw.autoCheckUpgrade, note: "已热重载生效" });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }


  if (req.method === "POST" && path === "/api/settings/runtime") {
    // 定时/持久化开关：sticky 落盘（默认关）、每日任务总开关/默认时间/并发
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    try {
      const res = await updateConfigFile((raw: any) => {
        if (body.stickyPersist !== undefined) {
          raw.sticky = { ...(raw.sticky ?? {}), persist: body.stickyPersist === true };
        }
        if (body.dailyTest !== undefined) {
          const cur = raw.dailyTest ?? {};
          const patch = body.dailyTest ?? {};
          const merged: any = { ...cur };
          if (patch.enabled !== undefined) merged.enabled = patch.enabled === true;
          if (patch.hour !== undefined) merged.hour = Number(patch.hour);
          if (patch.minute !== undefined) merged.minute = Number(patch.minute);
          if (patch.concurrency !== undefined) merged.concurrency = Number(patch.concurrency);
          raw.dailyTest = normalizeDailyTest(merged);
        }
        return { raw };
      });
      if (res instanceof Response) return res;
      const next = deps.reloadRuntime();
      const dtStatus: any = deps.dailyTest?.status();
      logSystem("runtime_settings", `sticky.persist=${next.sticky.persist} dailyTest=${JSON.stringify(next.dailyTest)}`, "info");
      return json(200, {
        ok: true,
        sticky: next.sticky,
        dailyTest: next.dailyTest,
        dailyTestEnabledTemplates: dtStatus
          ? Object.entries(dtStatus.templates).filter(([, v]: any) => v?.schedule?.enabled).map(([k]) => k)
          : [],
        nextRunAt: dtStatus?.nextRunAt ?? null,
      });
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
    try {
      await updateConfigFile((raw: any) => {
        raw.stats = stats;
        return { raw };
      });
      // reloadRuntime 内部会 configureStats(next.stats) —— 改粒度丢旧时间桶也由它处理
      deps.reloadRuntime();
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
    try {
      await updateConfigFile((raw: any) => {
        raw.monitor = monitor;
        return { raw };
      });
      // reloadRuntime 内部会 configureMonitor(next.monitor)
      deps.reloadRuntime();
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
    try {
      const res = await updateConfigFile((raw: any) => {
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
        return { raw, name, enabled, n };
      });
      if (res instanceof Response) return res;
      // 同步内存：开关立即生效，不用为了开一个供应商重启服务
      for (const live of deps.cfg().instances) {
        if (live.template === res.name) live.enabled = res.enabled;
      }
      return json(200, { ok: true, template: res.name, enabled: res.enabled, instances: res.n, note: res.enabled ? "已启用并立即生效" : "已停用并立即生效" });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }


  if (req.method === "POST" && path === "/api/instance/update") {
    // 更新某个实例的 proxy / apiKey / enabled（写 config.json，需重启生效）
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    try {
      const res = await updateConfigFile((raw: any) => {
        const id = String(body.id ?? "");
        const found = findInstanceTarget(raw, id);
        if (!found) return json(404, { error: `unknown instance: ${id}` });
        const { target, isLegacy } = found;
        if (body.name !== undefined) target.name = String(body.name).trim();
        if (body.proxy !== undefined) target.proxy = String(body.proxy);
        if (body.proxyPool !== undefined) target.proxyPool = String(body.proxyPool).trim();
        if (body.exit !== undefined) {
          const ev = String(body.exit).trim();
          if (ev) target.exit = ev; else delete target.exit;
        }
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
        return { raw, id, target };
      });
      if (res instanceof Response) return res;
      // 同步内存里的配置，否则 /api/config 仍返回旧值
      const live = deps.cfg().instances.find(i => i.id === res.id);
      if (live) Object.assign(live, res.target);
      return json(200, { ok: true, note: "已生效" });
    } catch (e) {
      return json(500, { error: String(e).slice(0, 120) });
    }
  }


  if (req.method === "POST" && path === "/api/config/reset") {
    // 模板初始化 / 恢复默认设置：先把当前 config.json 备份成 .bak-<时间戳>，
    // 再按 config.example.json 重置模板，保留带真实密钥或已启用的实例。
    try {
      const raw = readConfigFile();
      const example = JSON.parse(readFileSync(join(projectRoot(), "config.example.json"), "utf8"));
      const bak = `${configPath()}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      writeConfigFile(raw, bak); // 备份也原子写：写到一半崩了不会留下半截备份
      const { config, preserved, dropped, templates } = resetConfigFromExample(raw, example);
      writeConfigFile(config);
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
    try {
      const res = await updateConfigFile((raw: any) => {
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
        ...(String(body.exit ?? "").trim() ? { exit: String(body.exit).trim() } : {}),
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
        return { raw, id };
      });
      if (res instanceof Response) return res;
      deps.reloadRuntime();
    logSystem("instance_add", `instance=${body.name ?? body.id ?? "unknown"}`);
      return json(200, { ok: true, id: res.id, note: "已热重载生效" });
    } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
  }


  if (req.method === "POST" && path === "/api/instance/delete") {
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    try {
      const res = await updateConfigFile((raw: any) => {
        const id = String(body.id ?? "");
        const before = (raw.instances ?? []).length;
        raw.instances = (raw.instances ?? []).filter((i: any) => i.id !== id);
        if (raw.instances.length === before) return json(404, { error: `unknown instance: ${id}` });
        return { raw };
      });
      if (res instanceof Response) return res;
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
    try {
      const res = await updateConfigFile((raw: any) => {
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
        return { raw, tpl, before, kept, beforeModels };
      });
      if (res instanceof Response) return res;
      // reloadRuntime 内部会 loadConfig() 重新读盘并整体替换 liveCfg，
      // 所以这里**不要**再就地改 deps.cfg() 里的对象 —— 那个旧对象马上就被丢弃了。
      deps.reloadRuntime();
      return json(200, {
        ok: true,
        template: tplName,
        count: res.tpl.models.length,
        added: models.filter((m: string) => !res.before.has(m)).length,
        removed: res.beforeModels.filter((m: string) => !res.kept.has(m)).length,
        note: "已热重载生效",
      });
    } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
  }


  if (req.method === "POST" && path === "/api/models/toggle") {
    // 颗粒度在实例级：传 instanceId + modelId + enabled，改该实例的 disabledModels
    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
    try {
      const res = await updateConfigFile((raw: any) => {
        const iid = String(body.instanceId ?? "");
        const modelId = String(body.modelId ?? "");
        const inst = (raw.instances ?? []).find((i: any) => i.id === iid);
        if (!inst) return json(404, { error: `unknown instance: ${iid}` });
        const disabled = new Set<string>(Array.isArray(inst.disabledModels) ? inst.disabledModels : []);
        if (body.enabled === false) disabled.add(modelId); else disabled.delete(modelId);
        inst.disabledModels = [...disabled];
        return { raw, disabledModels: [...disabled] };
      });
      if (res instanceof Response) return res;
      return json(200, { ok: true, disabledModels: res.disabledModels });
    } catch (e) { return json(500, { error: String(e).slice(0, 120) }); }
  }


  /* ── /api/mcp：MCP 工具端点（search / embed） ── */
  if (req.method === "POST" && path === "/api/mcp") {
    return handleMcp(req, deps.mcpTools());
  }


  return null;
}
