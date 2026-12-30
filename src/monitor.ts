/**
 * 监控（学 cpa）：成功/失败计数 + 按供应商的红黄绿状态。
 * 计数为纯内存态，重启清零（不持久化）。
 * 只记成功/失败次数（不记 token）。
 *
 * 日志：requests.log（逐请求，按等级阈值过滤）、system.log（系统事件）。
 * 两个文件都是 5MB 轮转、保留一份 .1。以前只有 requests.log 会轮转。
 * （早期文档里说非 200 另落 logs/errors.log —— 那个文件从来没实现过，已删除此说法。）
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync, statSync, renameSync, unlinkSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { DEFAULT_STATS_CONFIG, normalizeStatsConfig, projectRoot, normalizeLogLevel, normalizeMonitorConfig, DEFAULT_MONITOR_CONFIG } from "./config.ts";
import type { StatsConfig, LogLevel, MonitorConfig } from "./config.ts";

export interface Overview {
  total_requests: number;
  success_count: number;
  error_count: number;
  success_rate: number;
}
/** 供应商级统计（cpa ProviderStat 风格，去掉 token 字段） */
export interface ProviderStat {
  name: string;
  status: "healthy" | "cooldown" | "error";
  total_requests: number;
  error_rate: number;
  errors: number;
}

/** 实例级统计（每个供应商实例自己的红绿灯） */
export interface InstanceStat {
  id: string;
  template: string;
  success: number;
  failure: number;
  total: number;
  error_rate: number;
  status: "healthy" | "degraded" | "error" | "idle";
}

export interface ResolvedStatsConfig extends StatsConfig {
  /** 每格毫秒数，由 blockMinutes 换算 */
  blockMs: number;
}

export type BlockState = "idle" | "success" | "failure" | "mixed";
export interface StatusBlock { state: BlockState; success: number; failure: number; start: number }

interface Persisted {
  overview: Overview;
  providers: Record<string, { total: number; errors: number }>;
  /** 实例级：id → {success, failure} */
  instances: Record<string, { success: number; failure: number; template: string }>;
  /** 状态桶（时间戳 → {success, failed}）；blockMs 用于切换粒度后丢弃旧桶 */
  blocks: Record<string, { success: number; failed: number }>;
  blockMs?: number;
}

let customLogPath: string | null = null;
/**
 * 日志目录。logPath 可写相对（相对项目根）或**绝对**路径。
 * 以前一律 `join(projectRoot(), p)`：传 `/var/log/myrelay` 会变成
 * `<项目根>/var/log/myrelay`，绝对路径静默失效。
 */
const LOG_DIR = () => {
  const p = customLogPath || "logs";
  return isAbsolute(p) ? p : join(projectRoot(), p);
};
const SYSTEM_LOG = () => join(LOG_DIR(), "system.log");

/**
 * 日志脱敏：抹掉常见形态的密钥。
 * 上游错误文本 / 请求体里可能夹带 API key（ECH 失败时 curl 的命令行会带上
 * -H authorization: Bearer <key>），日志一旦落盘就是明文泄漏。
 */
export function scrubSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(/\b(sk|oc_sk|nvapi|key|token)[-_][A-Za-z0-9._-]{8,}/gi, "$1-***")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1***")
    .replace(/((?:api[-_]?key|apikey|authorization)\s*[:=]\s*)[A-Za-z0-9._~+/=-]{8,}/gi, "$1***");
}

/** system.log 的等级标签：四档一一对应，不再把 info/warn/error 压成同一个 [SYSTEM]。 */
const LEVEL_TAG: Record<LogLevel, string> = {
  off: "OFF",
  error: "ERROR",
  warn: "WARN",
  info: "INFO",
  debug: "DEBUG",
};

/* ── 日志自身 I/O 失败的上报 ───────────────────────────────────────────────
 *
 * 日志写不进去 / 读不出来（磁盘满、目录没权限、路径被删）时，原来的空 catch 让它彻底
 * 消失：面板日志区一片空白，看起来像「没有请求」，实际是「一个字节都没写下来」。
 *
 * 改成：计数 + 每 60 秒最多往 stderr 吼一次。stderr 是 supervisor 的兜底通道，
 * 也是「日志系统自己坏了」时唯一还能说话的地方。计数经 getLogIoFailures()
 * 透给 /health 和面板，坏没坏一眼能看出来。
 */
let logIoFailures = 0;
let logIoReportedAt = 0;
const LOG_IO_REPORT_MS = 60_000;

/** 日志写盘失败累计次数（0 = 日志系统正常） */
export function getLogIoFailures(): number {
  return logIoFailures;
}

function noteLogIoFailure(where: string, e: unknown): void {
  logIoFailures++;
  const now = Date.now();
  if (now - logIoReportedAt < LOG_IO_REPORT_MS) return;
  logIoReportedAt = now;
  // 绝不能走 logSystem —— 那正是写不进去的东西
  console.error(
    `[myrelay] 日志读写失败（累计 ${logIoFailures} 次，最近一次 ${where}）：${String((e as Error)?.message ?? e).slice(0, 160)}`,
  );
}

/** 测试钩子：清空计数与节流状态，避免用例互相污染 */
export function __resetLogIoFailures(): void {
  logIoFailures = 0;
  logIoReportedAt = 0;
}

/** 记录系统事件日志。level: info=关键事件, warn=降级/隔离, error=故障, debug=详细事件。受日志等级阈值控制。 */
export function logSystem(event: string, details?: string, level: LogLevel = "info"): void {
  if (LEVEL_ORDER[level] > LEVEL_ORDER[logLevel]) return;
  try {
    mkdirSync(LOG_DIR(), { recursive: true });
    rotateIfNeeded(SYSTEM_LOG());
    const ts = new Date().toISOString();
    // 标签直接用真实等级：以前 info/warn/error 全压成 [SYSTEM]，等级在写盘时就丢了。
    const tag = LEVEL_TAG[level];
    const line = `${ts} [${tag}] ${event}${details ? " " + scrubSecrets(details) : ""}\n`;
    appendFileSync(SYSTEM_LOG(), line);
  } catch (e) {
    noteLogIoFailure("logSystem", e);
  }
}

const emptyOverview = (): Overview => ({ total_requests: 0, success_count: 0, error_count: 0, success_rate: 0 });
let overview: Overview = emptyOverview();
let byProvider = new Map<string, { total: number; errors: number }>();
let byInstance = new Map<string, { success: number; failure: number; template: string }>();
let blocks = new Map<number, { success: number; failed: number }>();
let dirReady = false;
let statsConfig: ResolvedStatsConfig = {
  ...DEFAULT_STATS_CONFIG,
  blockMs: DEFAULT_STATS_CONFIG.blockMinutes * 60 * 1000,
};

/** 面板红绿灯口径（错误率阈值）。启动时从 config 注入。 */
let monitorConfig: MonitorConfig = { ...DEFAULT_MONITOR_CONFIG };

/** 应用 config.json 的 monitor 配置（红绿灯口径）。 */
export function configureMonitor(config?: Partial<MonitorConfig> | null): void {
  monitorConfig = normalizeMonitorConfig(config);
}

export function getMonitorConfig(): MonitorConfig {
  return { ...monitorConfig };
}

/** 启动时应用 config.json 的 stats 配置。只改格数可保留旧桶；改时间粒度则不能沿用旧桶。 */
export function configureStats(config?: Partial<StatsConfig> | null): void {
  const next = normalizeStatsConfig(config);
  const blockMs = next.blockMinutes * 60 * 1000;
  if (blockMs !== statsConfig.blockMs) blocks.clear();
  statsConfig = { ...next, blockMs };
}

export function getStatsConfig(): ResolvedStatsConfig {
  return { ...statsConfig };
}

/** 把时间戳对齐到当前配置的桶起点 */
function blockStart(ts: number): number { return Math.floor(ts / statsConfig.blockMs) * statsConfig.blockMs; }

function ensureDir(): void {
  if (dirReady) return;
  mkdirSync(LOG_DIR(), { recursive: true });
  dirReady = true;
}





/** 记一次请求。provider = 供应商(模板)名；instanceId = 具体实例 id（可选，用于实例级红绿灯）。 */
/**
 * 「静默记账」作用域：面板测试示例期间的 record() 不写统计（避免测试污染监控）。
 *
 * 为什么用 AsyncLocalStorage 而不是一个全局布尔：批量测试是并发的，全局开关会被
 * 先结束的那条测试提前关掉，后面的测试反而把 4xx 记进统计；反过来，测试进行中
 * 的真实用户请求也会被吞掉。作用域版两边都不会错。
 */
const silentCtx = new AsyncLocalStorage<boolean>();

/** 在「不记统计」的作用域里跑 fn（fn 内部及其下游的 record() 全部静默） */
export function runSilent<T>(fn: () => Promise<T>): Promise<T> {
  return silentCtx.run(true, fn);
}

/** 当前是否处在静默作用域内（测试用） */
export function isSilent(): boolean {
  return silentCtx.getStore() === true;
}

export function record(status: number, provider: string, error?: string, instanceId?: string): void {
  if (silentCtx.getStore() === true) return;
  const failed = status !== 200;
  overview.total_requests++;
  if (failed) overview.error_count++; else overview.success_count++;
  overview.success_rate = overview.total_requests
    ? Math.round((overview.success_count / overview.total_requests) * 10000) / 100 : 0;

  const p = byProvider.get(provider) ?? { total: 0, errors: 0 };
  p.total++;
  if (failed) p.errors++;
  byProvider.set(provider, p);

  // 实例级计数（每个实例自己的成功/失败）
  if (instanceId) {
    const inst = byInstance.get(instanceId) ?? { success: 0, failure: 0, template: provider };
    if (failed) inst.failure++; else inst.success++;
    inst.template = provider;
    byInstance.set(instanceId, inst);
  }

  // 按配置粒度累计（滚动窗口）
  const bk = blockStart(Date.now());
  const b = blocks.get(bk) ?? { success: 0, failed: 0 };
  if (failed) b.failed++; else b.success++;
  blocks.set(bk, b);
  // 丢掉窗口外的旧桶
  const cutoff = bk - statsConfig.blockCount * statsConfig.blockMs;
  for (const k of blocks.keys()) if (k < cutoff) blocks.delete(k);

  // 纯内存计数：落盘由 logRequest() 负责（带 url/latency 等完整上下文）
}

const REQUEST_LOG = () => join(LOG_DIR(), "requests.log");
/** 单个日志文件的轮转上限：超了就滚成 .1（保留一份），requests.log 与 system.log 共用 */
const LOG_ROTATE_MAX = 5 * 1024 * 1024;

/**
 * 超 5MB 就把 file 滚成 file.1（旧的 .1 先删）。
 * 以前只有 requests.log 有这个逻辑，system.log 无上限增长。
 */
function rotateIfNeeded(file: string): void {
  try {
    if (!existsSync(file)) return;
    if (statSync(file).size <= LOG_ROTATE_MAX) return;
    const backup = file + ".1";
    if (existsSync(backup)) unlinkSync(backup);
    renameSync(file, backup);
  } catch (e) {
    noteLogIoFailure("rotate", e);
  }
}

// —— 日志等级阈值：error < warn < info < debug；只写 ≥ 阈值的行 ——
const LEVEL_ORDER: Record<LogLevel, number> = { off: -1, error: 0, warn: 1, info: 2, debug: 3 };
let logLevel: LogLevel = "warn";

export function configureLogLevel(level?: unknown): void { logLevel = normalizeLogLevel(level); }

/** 设置日志目录路径（相对项目根或绝对），立即生效。 */
export function setLogPath(path: string): void {
  customLogPath = path || null;
  // 路径变了，目录就未必建过：ensureDir 的缓存必须作废
  dirReady = false;
  try { mkdirSync(LOG_DIR(), { recursive: true }); } catch (e) { noteLogIoFailure("setLogPath", e); }
}

/** 当前生效的日志目录（绝对路径），供面板显示 */
export function getLogDir(): string {
  return LOG_DIR();
}
export function getLogLevel(): LogLevel { return logLevel; }

function levelForStatus(status: number): LogLevel {
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  return "info"; // 2xx/3xx 成功
}

/**
 * 逐请求结构化日志。等级由状态码决定：5xx=error、4xx=warn、2xx/3xx=info；
 * debug 是独立等级（请求体单独一行 level=debug）。阈值：只写 ≥ logLevel 的行。
 *
 * path = 客户端真正打的端点（/v1/chat/completions、/v1/messages、/v1/responses…）。
 * 以前没有这个字段：一个中转同时说三种协议，日志里却分不清这条是哪个端点来的。
 */
export function logRequest(status: number, model: string, instanceId: string, latencyMs: number, provider?: string, session?: string, error?: string, body?: any, path?: string): void {
  if (logLevel === "off") return;
  const level = levelForStatus(status);
  // 等级阈值：只写「等级 ≥ 阈值」的行。
  // error=只记 5xx；warn=错误+4xx；info=再加成功(2xx)；debug=最全。
  // 以前只判了 logLevel==="error"，导致 warn/info/debug 三档写出来完全一样。
  if (LEVEL_ORDER[level] > LEVEL_ORDER[logLevel]) return;
  try {
    ensureDir();
    rotateIfNeeded(REQUEST_LOG());
    const sess = session && session.length > 40 ? session.slice(0, 40) + "…" : (session ?? "-");
    const ts = new Date().toISOString();
    const ep = path ? ` path=${path}` : "";
    const head = `${ts} level=${level}${ep} status=${status} provider=${provider ?? "-"} instance=${instanceId} model=${model} ms=${latencyMs} session=${sess}`;
    const errorDetail = error ? ` error=${scrubSecrets(error.slice(0, 200))}` : "";
    appendFileSync(REQUEST_LOG(), `${head}${errorDetail}\n`);
    // debug 是独立等级：请求体单独一行 level=debug，而不是拼在成功行尾。
    // 以前 body 拼在行尾，level=debug 永远不会出现在日志里，"四档"实际只有三档。
    if (logLevel === "debug" && body) {
      try {
        appendFileSync(REQUEST_LOG(),
          `${ts} level=debug${ep} status=${status} provider=${provider ?? "-"} instance=${instanceId} model=${model} ms=${latencyMs} session=${sess} body=${scrubSecrets(JSON.stringify(body).slice(0, 500))}\n`);
      } catch (e) { noteLogIoFailure("logRequest/debug", e); }
    }
  } catch (e) { noteLogIoFailure("logRequest", e); }
}

/**
 * 清空日志文件。kind 指定清哪个（requests / system）及其 .1 轮转备份；
 * 不传 kind 则两个都清（保留旧行为，供内部/脚本调用）。
 */
/** 额度测试（test-instance）逐条结果：silent 测试不走 logRequest，这里单独落一行，
 *  带 test=quota 标记便于和真实流量区分。 */
export function logTestResult(
  pool: string,
  instanceId: string,
  exitName: string,
  ok: boolean,
  status: number,
  elapsedMs: number,
  error?: string,
): void {
  if (logLevel === "off") return;
  const level: LogLevel = ok ? "info" : status >= 500 ? "error" : "warn";
  if (LEVEL_ORDER[level] > LEVEL_ORDER[logLevel]) return;
  try {
    ensureDir();
    rotateIfNeeded(REQUEST_LOG());
    const ts = new Date().toISOString();
    const err = error ? ` error=${scrubSecrets(String(error).slice(0, 200))}` : "";
    appendFileSync(
      REQUEST_LOG(),
      `${ts} level=${level} test=quota pool=${pool} instance=${instanceId} exit=${exitName} ok=${ok} status=${status} ms=${elapsedMs}${err}\n`,
    );
  } catch (e) { noteLogIoFailure("logTestResult", e); }
}

export function clearLogs(kind?: "requests" | "system"): { cleared: string[] } {
  const files = kind === "system"
    ? [SYSTEM_LOG(), SYSTEM_LOG() + ".1"]
    : kind === "requests"
      ? [REQUEST_LOG(), REQUEST_LOG() + ".1"]
      : [REQUEST_LOG(), REQUEST_LOG() + ".1", SYSTEM_LOG(), SYSTEM_LOG() + ".1"];
  const cleared: string[] = [];
  for (const f of files) {
    try {
      if (existsSync(f)) { writeFileSync(f, ""); cleared.push(f.replace(projectRoot() + "/", "")); }
    } catch (e) { noteLogIoFailure("clearLogs", e); }
  }
  return { cleared };
}

/** 读日志尾部，供面板展示。file = requests | errors；返回最近 lines 行。 */
/**
 * 取行首的 ISO 时间戳（毫秒）。没有合法时间戳返回 NaN。
 *
 * 以前用 Date.parse(line.slice(0, 30))：ISO 时间戳只有 24 字符，切 30 会把
 * 后面的内容（"[SYSTEM] xxx" / "level=info ..."）一起切进去，Date.parse 直接
 * 返回 NaN —— 于是「按时间清空」一行都删不掉，日期筛选永远返回空。
 */
function lineTimestamp(line: string): number {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/.exec(line);
  if (!m) return NaN;
  return Date.parse(m[1]);
}

/** 按时间清空：删除指定时间之前的日志行，保留之后的。 */
export function clearLogsBefore(beforeMs: number, kind?: "requests" | "system"): { cleared: string[]; kept: number } {
  const cleared: string[] = [];
  let kept = 0;
  let paths: string[] = [];
  if (kind === "requests") {
    paths = [REQUEST_LOG(), REQUEST_LOG() + ".1"];
  } else if (kind === "system") {
    paths = [SYSTEM_LOG(), SYSTEM_LOG() + ".1"];
  } else {
    paths = [REQUEST_LOG(), REQUEST_LOG() + ".1", SYSTEM_LOG(), SYSTEM_LOG() + ".1"];
  }
  for (const p of paths) {
    if (!existsSync(p)) continue;
    const lines = readFileSync(p, "utf8").split("\n").filter(Boolean);
    const kept_lines = lines.filter(line => {
      const ts = lineTimestamp(line);
      if (isNaN(ts)) return true;
      return ts >= beforeMs;
    });
    const removed = lines.length - kept_lines.length;
    if (removed > 0) {
      cleared.push(`${p.replace(projectRoot() + "/", "")}: 删 ${removed} 行`);
      writeFileSync(p, kept_lines.length ? kept_lines.join("\n") + "\n" : "");
    }
    kept += kept_lines.length;
  }
  return { cleared, kept };
}


/** 按日期读取日志行（ISO 时间戳前 30 字符解析），返回该日期范围内的行。 */
export function readLogByDate(kind: "requests" | "system", startMs: number, endMs: number): string[] {
  const paths = [join(LOG_DIR(), `${kind}.log`), join(LOG_DIR(), `${kind}.log.1`)];
  const all: string[] = [];
  for (const p of paths) {
    if (!existsSync(p)) continue;
    const lines = readFileSync(p, "utf8").split("\n").filter(Boolean);
    for (const line of lines) {
      const ts = lineTimestamp(line);
      if (!isNaN(ts) && ts >= startMs && ts <= endMs) all.push(line);
    }
  }
  // 新的在后（.log 追加），合并后按时间正序
  return all.sort((a, b) => lineTimestamp(a) - lineTimestamp(b));
}


export function readLogTail(file: "requests" | "system", lines = 200): { file: string; lines: string[]; truncated: boolean } {
  // 以前固定读 REQUEST_LOG()，导致面板切到「系统日志」仍显示请求日志
  const p = file === "system" ? SYSTEM_LOG() : REQUEST_LOG();
  try {
    if (!existsSync(p)) return { file, lines: [], truncated: false };
    const text = readFileSync(p, "utf8");
    const all = text.split("\n").filter(Boolean);
    const shown = all.slice(-lines);
    return { file, lines: shown, truncated: all.length > shown.length };
  } catch (e) {
    // 读不出来 ≠ 没有日志。以前这里返回空数组，面板显示「暂无日志」，
    // 和「一个请求都没来过」长得一模一样。
    noteLogIoFailure("readLogTail", e);
    return { file, lines: [], truncated: false };
  }
}

export function getOverview(): Overview { return { ...overview }; }

/** 按配置返回状态块（默认 20 个 × 10 分钟，照 CPA statusBarDataFromRecentRequests） */
export function getStatusBlocks(): StatusBlock[] {
  const now = Date.now();
  const current = blockStart(now);
  const out: StatusBlock[] = [];
  for (let i = statsConfig.blockCount - 1; i >= 0; i--) {
    const start = current - i * statsConfig.blockMs;
    const b = blocks.get(start) ?? { success: 0, failed: 0 };
    const total = b.success + b.failed;
    const state: BlockState = total === 0 ? "idle"
      : b.failed === 0 ? "success"
      : b.success === 0 ? "failure" : "mixed";
    out.push({ state, success: b.success, failure: b.failed, start });
  }
  return out;
}

/** 按供应商聚合（cpa 规则：错误率超阈值红，>0% 黄，=0% 绿；阈值见 config.monitor.errorRateThreshold） */
export function getProviderStats(): ProviderStat[] {
  return [...byProvider.entries()].map(([name, s]) => {
    const errorRate = s.total ? Math.round((s.errors / s.total) * 10000) / 100 : 0;
    const status: ProviderStat["status"] =
      errorRate > monitorConfig.errorRateThreshold ? "error" : errorRate > 0 ? "cooldown" : "healthy";
    return { name, status, total_requests: s.total, error_rate: errorRate, errors: s.errors };
  }).sort((a, b) => b.total_requests - a.total_requests);
}

/** 实例级红绿灯：每个实例的成功/失败计数 + 状态 */
export function getInstanceStats(): InstanceStat[] {
  return [...byInstance.entries()].map(([id, s]) => {
    const total = s.success + s.failure;
    const errorRate = total ? Math.round((s.failure / total) * 10000) / 100 : 0;
    const status: InstanceStat["status"] =
      total === 0 ? "idle"
        : errorRate > monitorConfig.errorRateThreshold ? "error"
        : errorRate > 0 ? "degraded" : "healthy";
    return { id, template: s.template, success: s.success, failure: s.failure, total, error_rate: errorRate, status };
  }).sort((a, b) => b.total - a.total);
}

/** 清空内存计数（模拟进程重启） */
export function resetMonitor(): void {
  overview = emptyOverview();
  byProvider.clear();
  byInstance.clear();
  blocks.clear();
  // 口径也回到默认：否则测试里改过的阈值会漏到后面的用例
  monitorConfig = { ...DEFAULT_MONITOR_CONFIG };
}

/** 彻底清空（内存 + 磁盘），面板“重置统计”用 */
export function wipeCounters(): void {
  overview = emptyOverview();
  byProvider.clear();
  byInstance.clear();
  blocks.clear();
}
