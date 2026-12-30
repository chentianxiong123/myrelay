import { handlePanel } from "./routes/panel.ts";
import { handleV1 } from "./routes/v1.ts";
import { json } from "./http.ts";
import { createDailyTestScheduler } from "./daily-test.ts";
import { loadState, mergeState, saveState, type PersistedState } from "./state-store.ts";
import { Router } from "./router.ts";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { projectRoot, normalizeStatsConfig, loadConfig, assertInstancesSurvived, resetConfigFromExample, isLocalProxy, normalizeLogLevel, normalizeCooldownRules, readConfigFile, writeConfigFile, configPath } from "./config.ts";
import type { AppConfig } from "./config.ts";
import { clearLogsBefore, readLogByDate, getOverview, getProviderStats, getStatusBlocks, getInstanceStats, getStatsConfig, configureStats, configureLogLevel, getLogLevel, readLogTail, clearLogs, setLogPath, logSystem, configureMonitor, getLogIoFailures } from "./monitor.ts";
import { getVersion, getCommit } from "./version.ts";
import { checkUpgrade } from "./upgrade.ts";
import { probeUpstream } from "./probe.ts";
import { probeAlive, setSessionCacheMax } from "./net.ts";
import { claudeReqToChat, chatResToClaude, chatStreamToClaude } from "./protocols/claude.ts";
import { responsesReqToChat, chatResToResponses, chatStreamToResponses } from "./protocols/responses.ts";
import { runProviderAction } from "./providers/actions.ts";
import { getSearchProvider, searchProviderList, SEARCH_PROVIDERS } from "./search/index.ts";
import { handleMcp, type McpTool } from "./mcp.ts";
import { catalogDetail } from "./mcp-catalog.ts";
import { loadSticky, bindStickySource, flushSticky, setStickyPersistEnabled } from "./sticky-store.ts";

export function buildRouter(
  cfg: AppConfig,
  seedSticky?: Map<string, import("./gateway.ts").StickyEntry>,
  onBan?: (instanceId: string, ruleName: string) => void,
  onCooldown?: (instanceId: string, ruleName: string, cooldownMs: number) => void,
  seedHealth?: Record<string, { cooldownUntil: number; fails: number; banned?: boolean; banRule?: string }>,
  seedPool?: { exitHealth?: Record<string, { cooldownUntil: number; fails: number }>; pairHealth?: Record<string, { cooldownUntil: number; fails: number }> },
): Router {
  return new Router(cfg, seedSticky, onBan, onCooldown, seedHealth, seedPool);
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
  // 同理：logPath 以前只有面板保存那一刻生效，重启就丢（回到默认 logs/），
  // 而且绝对路径会被 join 成 <项目根>/<绝对路径>。
  setLogPath(cfg.logPath || "logs");
  setSessionCacheMax(cfg.sessionMax ?? 8);
  configureStats(cfg.stats);
  configureMonitor(cfg.monitor);

  /**
   * 命中永久隔离 → 写回 config.json（实例的 banned 标记）。
   * 持久化的理由：隔离是「这个出口永久不能用」的判断，重启后不该又把它放回池里。
   * 写文件用 try/catch 兜住：写失败也不能影响请求处理（内存态已隔离）。
   */
  const persistBan = (instanceId: string, ruleName: string): void => {
    try {
      const raw = readConfigFile();
      const inst = (raw.instances ?? []).find((i: any) => i.id === instanceId);
      if (!inst) return;
      inst.banned = true;
      inst.banRule = ruleName;
      writeConfigFile(raw);
      logSystem("instance_banned", `instance=${instanceId} rule=${ruleName}`, "warn");
    } catch (e) {
      logSystem("instance_ban_persist_failed", `instance=${instanceId} error=${String(e).slice(0, 120)}`, "error");
    }
  };

  /** 冷却事件 → 系统日志：冷却规则链命中 / 默认退避，面板系统日志里能看到 */
  const logCooldown = (target: string, ruleName: string, cooldownMs: number): void => {
    const secs = Math.round(cooldownMs / 1000);
    const hours = Math.round(cooldownMs / 3600000);
    const dur = hours >= 1 ? `${hours}小时` : `${secs}秒`;
    // pair 级冷却传进来是 "instance@exit"，实例级冷却只是 "instance" —— 日志里分开写清楚
    const at = target.lastIndexOf("@");
    if (at > 0) {
      logSystem("pair_cooldown", `instance=${target.slice(0, at)} exit=${target.slice(at + 1)} rule=${ruleName} duration=${dur}`, "warn");
    } else {
      logSystem("instance_cooldown", `instance=${target} rule=${ruleName} duration=${dur}`, "warn");
    }
  };

  // 从磁盘载入 sticky pin（重启后不丢会话绑定，上游缓存不用重新热）
  const bindSticky = (r: Router): void => {
    bindStickySource(() => r.gateway.stickyMap, () => r.gateway.stickyVersion, liveCfg.sticky.ttlSeconds);
  };
  // 从磁盘恢复运行态（冷却 / 失败数 / 隔离 / 每日任务上次运行时间）：
  // 以前这些只在内存里，重启或一次热重载就全忘 —— 「429 已冻结 24 小时」立刻失效。
  let persisted: PersistedState | null = loadState();
  let dailyTest: ReturnType<typeof createDailyTestScheduler> | null = null;
  // sticky 落盘默认关闭（只留内存）：未开启时不读 logs/sticky.json、不写盘、不承担任何定时器
  setStickyPersistEnabled(liveCfg.sticky.persist === true);
  const initialSticky = liveCfg.sticky.persist ? loadSticky(liveCfg.sticky.ttlSeconds) : new Map();
  let router = buildRouter(liveCfg, initialSticky, persistBan, logCooldown, persisted?.health, {
    exitHealth: persisted?.exitHealth,
    pairHealth: persisted?.pairHealth,
  });
  bindSticky(router);

  /**
   * 状态落盘：改动后 debounce 500ms 写一次（原子写），进程退出前同步写。
   * 不每次改都写：批量测试一次能改二十个实例，逐个写盘太浪费。
   */
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const persistNow = (): void => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const snap: PersistedState = {
      version: 2,
      savedAt: new Date().toISOString(),
      health: router?.gateway?.snapshot() ?? {},
      exitHealth: router?.gateway?.snapshotExits() ?? {},
      pairHealth: router?.gateway?.snapshotPairs() ?? {},
      dailyTest: dailyTest?.snapshot() ?? {},
    };
    if (saveState(snap)) persisted = snap;
  };
  const scheduleSave = (): void => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; persistNow(); }, 500);
  };
  router.gateway.onChange = scheduleSave;
  process.on("exit", persistNow);
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, () => { persistNow(); process.exit(0); });
  }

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
   * 最近一次「读配置失败」的记录。null = 配置读得好好的。
   * 面板 / API 会把它透出去，避免「配置坏了但界面一切正常」。
   */
  let configError: { at: string; path: string; message: string } | null = null;

  /**
   * 热重载：读 config.json → 重建 Router + 应用 stats。
   * 适用于开关 provider、加/删实例、改模型等写 config 的操作。
   *
   * 读不出来 / 解析不了就**抛**（ConfigParseError），liveCfg 保持不动 ——
   * 以前这里靠 loadJson 的 `catch { return {} }` 兜底，坏 config 会被当成
   * 「0 实例的空配置」正常换上，服务不报错、不重启，只是所有请求开始 503。
   *
   * 再加一道闸：新配置 0 实例而旧配置有实例时拒绝替换。合法的「全删实例」
   * 不存在（禁用实例只是 enabled=false，实例条目还在），所以这是事故特征。
   */
  const reloadRuntime = (): AppConfig => {
    const next = loadConfig();
    assertInstancesSurvived(liveCfg?.instances?.length ?? 0, next);
    const prevStickyPersist = liveCfg?.sticky?.persist === true;
    liveCfg = next;
    configureStats(next.stats);
    configureMonitor(next.monitor);
    configureLogLevel(next.logLevel);
    setLogPath(next.logPath || "logs");
    setSessionCacheMax(next.sessionMax ?? 8);
    // 热重载保留旧网关的会话绑定（sticky），避免 reload 后会话重选出口（身份漂移）
    const seedSticky = router?.gateway?.stickyMap;
    // 热重载同样要把 health 带过去：一次 config 改动不该把所有冷却清空
    const seedHealth = router?.gateway?.snapshot();
    const seedPool = {
      exitHealth: router?.gateway?.snapshotExits(),
      pairHealth: router?.gateway?.snapshotPairs(),
    };
    router = buildRouter(next, seedSticky, persistBan, logCooldown, seedHealth, seedPool);
    router.gateway.onChange = scheduleSave;
    bindSticky(router);
    // sticky 落盘开关随配置热生效：关 → 停定时器/停写盘；开 → 起定时器（并把磁盘上未过期的 pin 并回内存）
    const nextPersist = next.sticky.persist === true;
    applyStickyPersistence(nextPersist);
    if (nextPersist && !prevStickyPersist) {
      for (const [k, v] of loadSticky(next.sticky.ttlSeconds)) {
        if (!router.gateway.stickyMap.has(k)) router.gateway.stickyMap.set(k, v);
      }
    }
    // 每日任务调度：配置/实例变化后重算下一次唤醒（没有启用任务时保持零定时器）
    dailyTest?.reschedule();
    gatewayKeys = gatewayKeysOf(next);
    configError = null;
    lastMtimeError = "";
    logSystem("config_reload", `instances=${next.instances?.length ?? 0} templates=${Object.keys(next.templates ?? {}).length} rules=${next.cooldownRules?.length ?? 0}`, "info");
    return next;
  };

  /**
   * 自动感知：config.json 被外部改动（手改文件、别的进程）时，mtime 变了就热重载。
   * 否则面板会一直显示过期快照（比如文件里全关，界面还显示 23 个启用）。
   */
  let lastConfigMtime = 0;
  let lastMtimeError = "";
  /**
   * config.json 的 mtime。读不到时返回 0，但**不能静默** ——
   * 返回 0 会让下面的 syncConfigIfChanged 直接 return，等于「热重载功能悄悄失效」，
   * 面板从此显示过期快照（文件里全关，界面还显示 23 个启用），而且不留任何痕迹。
   *
   * 这里记一次 configError（按原因去重，避免每个请求刷一条），修好文件后
   * reloadRuntime 成功会把 lastMtimeError 清空，下次再坏还能再报一次。
   */
  const configMtime = (): number => {
    try {
      return statSync(configPath()).mtimeMs;
    } catch (e) {
      const message = `config.json 读不到 mtime：${String((e as Error)?.message ?? e).slice(0, 200)}`;
      if (message !== lastMtimeError) {
        lastMtimeError = message;
        configError = { at: new Date().toISOString(), path: configPath(), message };
        logSystem("config_stat_failed", message, "error");
      }
      return 0;
    }
  };
  const syncConfigIfChanged = (): void => {
    const m = configMtime();
    if (m === 0 || m === lastConfigMtime) return;
    lastConfigMtime = m;
    try {
      reloadRuntime();
    } catch (e) {
      // 旧配置继续在跑（liveCfg 没被替换），但这件事必须留下痕迹：
      // 记 error 日志 + 挂到 configError，面板与 /health 都能看到。
      // 修好文件后 mtime 会再变一次 → 自动重试成功 → configError 清空。
      const message = String((e as Error)?.message ?? e).slice(0, 300);
      configError = { at: new Date().toISOString(), path: configPath(), message };
      logSystem("config_reload_failed", `${message}（保持旧配置继续运行）`, "error");
    }
  };
  lastConfigMtime = configMtime();

  /**
   * 鉴权：空密钥 = 不鉴权（局域网放心用）。
   * 认两种头：Authorization: Bearer <key>（OpenAI 风格）和 x-api-key（Claude 风格）。
   * 面板与管理 API 不受限制，否则设了 key 就打不开面板了。
   */
  /**
   * 鉴权失败的痕迹。
   *
   * 以前 401 完全不留日志 —— 排查「某个渠道一直 401」时 myrelay 这边一条记录都
   * 没有，只能靠猜（今天就被卡了一次：DB 里 key 是 A、进程内存里是 B，光看
   * 两边配置根本看不出到底哪个在用）。这里按 30 秒节流记一次，只记「带了什么
   * 形态的凭证」，**绝不记凭证本身**。
   */
  let authFailCount = 0;
  let authFailReportedAt = 0;
  const noteAuthFailure = (path: string, req: Request): void => {
    authFailCount++;
    const now = Date.now();
    if (now - authFailReportedAt < 30_000) return;
    authFailReportedAt = now;
    const auth = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    const xkey = (req.headers.get("x-api-key") ?? "").trim();
    const shape = auth ? `authorization=${auth.length}位` : xkey ? `x-api-key=${xkey.length}位` : "无凭证";
    logSystem("auth_failed", `${path} ${shape}（30 秒内累计 ${authFailCount} 次）`, "warn");
  };

  const authed = (req: Request, path: string): boolean => {
    if (gatewayKeys.length === 0) return true;              // 未设密钥 → 全放行
    if (!path.startsWith("/v1/")) return true;               // 面板 / 管理 API 放行
    const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    const xkey = (req.headers.get("x-api-key") ?? "").trim();
    return gatewayKeys.includes(bearer) || (xkey !== "" && gatewayKeys.includes(xkey));
  };

  /** 解析某个搜索实例的出口（命名池优先 → 内联 proxy；ipFamily/noProxy 同实例） */
  const searchEgressFor = (inst: any): { proxy: string; ipFamily?: "auto" | "ipv4" | "ipv6"; noProxy?: string } => {
    let exitName: string | undefined = inst.exit || undefined;
    if (!exitName && inst.proxyPool && liveCfg.exits?.[inst.proxyPool] && !liveCfg.proxyPools?.[inst.proxyPool]) exitName = inst.proxyPool;
    if (!exitName && inst.proxyPool && liveCfg.proxyPools?.[inst.proxyPool]?.isActive !== false) {
      const pool = liveCfg.proxyPools[inst.proxyPool];
      if (pool) exitName = router.gateway.pickPoolExit(inst.id ?? inst.proxyPool, inst.proxyPool, pool, liveCfg.exits);
    }
    const ex = exitName ? liveCfg.exits?.[exitName] : undefined;
    const proxy = ex && !isLocalProxy(ex.url) ? ex.url : (inst.proxy ?? "");
    return {
      proxy,
      ipFamily: inst.ipFamily,
      noProxy: ex?.noProxy || inst.noProxy,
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
   * 面板「一键测试示例（搜索）」：只打指定实例，不走选路、不记统计。
   * 面板拿它来逐条显示「这个搜索供应商/出口现在还能不能出结果」。
   */
  const searchProbeOne = async (inst: any, query: string) => {
    const provider = getSearchProvider(inst.template);
    if (!provider) return { ok: false, elapsedMs: 0, error: `未知搜索供应商：${inst.template}` };
    const t0 = performance.now();
    // 单个实例最多等 20s：一个挂死的上游不能把整批测试拖成「永远在测」
    const TIMEOUT_MS = 20000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const out = await Promise.race([
        provider.search(query, 5, {
          egress: searchEgressFor(inst),
          apiKey: searchKeyFor(inst),
          extra: { ...(inst as Record<string, unknown>) },
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`搜索超时（${TIMEOUT_MS / 1000}s）`)), TIMEOUT_MS);
        }),
      ]);
      return {
        ok: true,
        hits: out.results?.length ?? 0,
        totalResults: out.totalResults,
        answer: out.answer ?? null,
        elapsedMs: Math.round(performance.now() - t0),
      };
    } catch (e: any) {
      return { ok: false, elapsedMs: Math.round(performance.now() - t0), error: String(e?.message ?? e).slice(0, 200) };
    } finally {
      if (timer) clearTimeout(timer);
    }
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
      const entry = catalogDetail(`search_${provider}`);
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

  logSystem("startup", `myrelay started, port=${cfg.port ?? 8787}, instances=${cfg.instances?.length ?? 0}, exits=${Object.keys(cfg.exits ?? {}).length}, pools=${Object.keys(cfg.proxyPools ?? {}).length}`);
  // sticky 定时落盘：仅在 sticky.persist=true 时启用（30 秒比对版本号，没变就不写，timer unref）。
  // 默认 false = sticky 只留内存，零定时器、不碰磁盘。退出时的强制落盘在 index.ts 里（受同一开关约束）。
  let stickySaver: ReturnType<typeof setInterval> | null = null;
  const applyStickyPersistence = (persist: boolean): void => {
    setStickyPersistEnabled(persist);
    if (persist && !stickySaver) {
      stickySaver = setInterval(() => { flushSticky(); }, 30_000);
      stickySaver.unref?.();
    } else if (!persist && stickySaver) {
      clearInterval(stickySaver);
      stickySaver = null;
    }
  };
  applyStickyPersistence(liveCfg.sticky.persist === true);

  // 每日任务调度器：每分钟看一眼「到点没」，到点就按模板跑一次测试示例，
  // 失败的实例交给现有冷却规则链处理（自动排除坏实例）。
  dailyTest = createDailyTestScheduler({
    cfg: () => liveCfg,
    router: () => router,
    seed: persisted?.dailyTest as any,
  });

  const server = Bun.serve({
    hostname: liveCfg.bind,
    port: liveCfg.port,
    // Bun 不配 idleTimeout 时默认约 20s：请求在没有任何字节活动时被服务端切断，
    // 并打印 "Bun.serve() timed out a request after 10 seconds"（文案写 10s，
    // 实测实际约 20.5s 才断 —— 那是 Bun 内部 10s 检查粒度 + 一次宽限）。
    // 推理型上游首字节延迟或思考停顿容易超这个阈值，SSE 流式会被腰斩。
    // 放到 120s：这是**空闲**上限，不是请求总时长上限 —— 长流式请求照常跑完。
    // 实测（本地对照）：默认配置 20.5s 被断；配 120 后 159s 仍在，
    // warning 消失（被切断的是客户端自己的超时，不是服务端）。
    idleTimeout: 120,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      // 外部改了 config.json 就热重载，保证面板看到的是最新配置
      syncConfigIfChanged();

      if (!authed(req, path)) {
        noteAuthFailure(path, req);
        return json(401, { error: { message: "invalid api key", type: "invalid_request_error" } });
      }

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

      // ---- 对外协议端点（OpenAI / Claude / Codex / 嵌入 / 搜索）----
      // 必须放在 GET 块之前：GET 块末尾是 catch-all 404，
      // /v1/models 在里面会被提前打回。
      const v1 = await handleV1(req, path, { router, runSearch, requireSession: () => liveCfg.sticky.requireSession });
      if (v1) return v1;

      // ---- 面板 API（/api/*）----
      const panel = await handlePanel(req, path, url, {
        cfg: () => liveCfg,
        router: () => router,
        gatewayKeys: () => gatewayKeys,
        reloadRuntime,
        configError: () => configError,
        panelAuthEnabled,
        panelAuthed,
        panelSessions: () => panelSessions,
        server: () => server,
        setPanelCookie,
        cookieValue,
        randToken,
        mcpTools,
        authed,
        searchProbe: searchProbeOne,
        dailyTest,
      });
      if (panel) return panel;

      if (req.method === "GET") {
        if (path === "/health" || path === "/__health") {
          return json(200, {
            status: configError ? "config_error" : "ok",
            templates: [...router.templates.keys()],
            instances: liveCfg.instances.length,
            configError,
            logIoFailures: getLogIoFailures(),
          });
        }
        return json(404, { error: "not found" });
      }

      return json(404, { error: "not found" });
    },
  });

  dailyTest?.start();
  const restoredHealth = Object.keys(persisted?.health ?? {}).length;
  if (restoredHealth) logSystem("state_restore", `health=${restoredHealth} file=state.json`, "info");
  return server;
}

