import { readFileSync, writeFileSync, renameSync, unlinkSync, existsSync } from "node:fs";
import { loadWorkerMap, workerUrl } from "./worker-map.ts";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 模板 = 一种供应商的"怎么转发"逻辑（opencodezen 自带 CLI 指纹）。
 * 同一模板可以开多个实例，每个实例有自己的代理 / 密钥。
 */
/** 一个凭据字段的声明 */
export interface CredentialField {
  /** 存到实例上的字段名：apiKey / proxy / 或自定义（如 accountId） */
  key: string;
  /** 面板显示名 */
  label: string;
  /** 占位提示 */
  placeholder?: string;
  /** 是否必填 */
  required?: boolean;
  /** 是否敏感（显示时打码） */
  secret?: boolean;
  /** 控件类型：text（默认）/ password / select / boolean */
  type?: "text" | "password" | "select" | "boolean";
  /** type=select 时的选项 */
  options?: { value: string; label: string }[];
  /** 字段下方的小字提示 */
  help?: string;
  /** 面板按钮：调后端 action 端点，把返回的字段写回 draft */
  action?: {
    /** 后端动作注册名（providerActions 里的键） */
    name: string;
    /** 按钮文案，如「换票」 */
    label: string;
    /** 写回哪个字段（默认 = 本字段 key） */
    targetField?: string;
    /** 从 draft 里取哪些字段作为请求体（默认取全部已填字段） */
    uses?: string[];
  };
}

/**
 * 每日任务（定时测一次，失败按冷却规则处理 → 自动排除坏实例）。
 *
 * 两级配置：全局 `dailyTest` 给默认值，模板里 `templates.<name>.dailyTest` 覆盖。
 * 只有 enabled=true 的模板才会被调度；时间按**本机时区**。
 */
export interface DailyTestConfig {
  enabled?: boolean;
  /** 几点跑（0-23），默认 4 点 */
  hour?: number;
  /** 几分跑（0-59），默认 0 */
  minute?: number;
  /** 测试并发（1-8），默认 3 */
  concurrency?: number;
  /** 测试提示语；缺省用 config.testPrompt */
  prompt?: string;
}

export interface ResolvedDailyTest {
  enabled: boolean;
  hour: number;
  minute: number;
  concurrency: number;
  prompt?: string;
}

export const DEFAULT_DAILY_TEST: ResolvedDailyTest = { enabled: false, hour: 4, minute: 0, concurrency: 3 };

/** 规范化：非法值一律回退到 base（模板级覆盖 → 全局默认 → 硬默认） */
export function normalizeDailyTest(raw: unknown, base: ResolvedDailyTest = DEFAULT_DAILY_TEST): ResolvedDailyTest {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const hour = Number(r.hour);
  const minute = Number(r.minute);
  const conc = Number(r.concurrency);
  return {
    enabled: r.enabled === undefined ? base.enabled : r.enabled === true,
    hour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : base.hour,
    minute: Number.isInteger(minute) && minute >= 0 && minute <= 59 ? minute : base.minute,
    concurrency: Number.isFinite(conc) && conc >= 1 && conc <= 8 ? Math.round(conc) : base.concurrency,
    prompt: typeof r.prompt === "string" && r.prompt.trim() ? r.prompt : base.prompt,
  };
}

export interface TemplateConfig {
  /** 模板类型：opencodezen / openai / cloudflare；未来 workbuddy / qoder */
  type: "opencodezen" | "openai" | "cloudflare" | "codebuddy" | "qoder" | "anthropic" | "codex" | "trae" | "cursor" | "dumate" | "freepi" | "deveco" | "freebuff" | "freecode" | "copilot";
  /**
   * 该上游需要哪些凭据字段（面板据此特化表单）。
   * 不给则默认只要 apiKey。例：cloudflare 要 accountId + apiKey；qoder 要 PAT。
   */
  fields?: CredentialField[];
  /** 获取密钥的页面，面板显示成链接 */
  keyUrl?: string;
  /** 模板级使用说明（面板实例编辑弹窗显示；如 agnes 的 ECH 出口说明） */
  help?: string;
  /** 该上游免密钥即可用（如 opencodezen 的公共免费层）。面板据此判断“已配置” */
  noKeyRequired?: boolean;
  /** 上游 base，如 https://opencode.ai/inference/openai/v1 */
  upstream?: string;
  /** Trae 的区域：cn=国内版(Cloud-IDE-JWT) / intl=国际版(Bearer)。缺省 cn */
  realm?: "cn" | "intl";
  /** qoder：false 时退回 PAT 直接 Bearer 的基础版路径，默认走 COSY 签名 */
  cosy?: boolean;
  /** 伪造的 User-Agent（opencodezen / codebuddy 用） */
  user_agent?: string;
  /** CodeBuddy CLI 版本（x-ide-version + UA 版本，缺省 2.109.2） */
  ide_version?: string;
  /** 该模板暴露的模型列表 */
  models?: string[];
  /** 每日任务（本模板的覆盖项，见 DailyTestConfig）：定时测一次，失败按冷却规则处理 */
  dailyTest?: DailyTestConfig;
  /**
   * 模板级「成长中心」动作（签到 / 积分 / 额度 / 任务领奖）。
   * 面板据此在实例卡片上渲染按钮 → 调 /api/provider/action（providerActions 里同名实现）。
   * 这类动作不写回实例字段，只把结果展示出来（与 fields[].action 的「换票」不同）。
   */
  actions?: TemplateAction[];
  /** 冷却时长覆盖（毫秒）；不设用全局 */
  cooldownMs?: number;
  /** 配额冷却时长覆盖（毫秒）；不设用全局 */
  quotaCooldownMs?: number;
  /** 退避策略覆盖：linear = base*(1+fails), exponential = base*2^fails（封顶 cooldownMaxMs） */
  cooldownStrategy?: "fixed" | "linear" | "exponential";
}

/** 一个模板级动作的声明 */
export interface TemplateAction {
  /** 后端动作注册名（providerActions[template][name]） */
  name: string;
  /** 按钮文案，如「每日签到」 */
  label: string;
  /** 动作分组（面板按组分区展示）：签到 / 积分 / 任务 / 账号 */
  group?: string;
  /** 是否为写操作（领取类动作，UI 上标黄/二次确认） */
  mutating?: boolean;
  /** 动作需要的额外参数（面板按需弹输入） */
  params?: { key: string; label: string; placeholder?: string }[];
}

/** 实例 = 模板的一次具体实现（想开几个开几个） */
export interface InstanceConfig {
  id: string;
  /** 引用的模板名 */
  template: string;
  name?: string;
  /** 手动开关；缺省即停用。只有显式 true 才参与路由 */
  enabled?: boolean;
  /** 出口代理池（空=直连；http/socks5，支持 ipv6）。多个则按策略轮换 */
  proxies?: string[];
  /** 绑定单一出口（exits 里的 key），1:1，等价于 new-api 渠道代理 */
  exit?: string;
  /** 绑定代理池（proxyPools 里的 key）。优先于内联 proxies/proxy */
  proxyPool?: string;
  /** 账号池（opencode 免费层留空 = Bearer public）。多个则按策略轮换 */
  apiKeys?: string[];
  /** 该实例禁用的模型（不对外提供）；空 = 全部开放。颗粒度是实例级，不是网关级 */
  disabledModels?: string[];
  /**
   * 被冷却规则链永久隔离（action=ban 命中）。隔离期间不参与路由，
   * 需在面板「解除隔离」或改本字段为 false 才恢复。
   */
  banned?: boolean;
  /** 触发隔离的规则名（展示用） */
  banRule?: string;
  /**
   * 直连白名单（逗号分隔），命中则绕过代理直连。这是用户显式选择，不算泄 IP。
   * 支持 `*`、`.example.com`（含子域）、`example.com`（含子域）。
   */
  noProxy?: string;
  /**
   * 直连出口 IP 族：auto(默认)|ipv4|ipv6。只作用于直连（无代理）；
   * 有代理时出口族由代理决定。ipv4/ipv6 会自解析并钉扎到 IP 字面量。
   */
  ipFamily?: "auto" | "ipv4" | "ipv6";
  /** 模板要求的额外凭据字段（如 cloudflare 的 accountId），按 TemplateConfig.fields 声明 */
  [extra: string]: any;
  /** 兼容旧配置：单代理 */
  proxy?: string;
  /** 兼容旧配置：单 key */
  apiKey?: string;
  /** OAuth 刷新令牌（设备码登录返回的 refresh_token，续期用） */
  refreshToken?: string;
  /** OAuth 令牌到期时间（ISO 字符串或 epoch ms） */
  expiresAt?: string;
}

/** 概览状态块配置：blockCount 个、每格 blockMinutes 分钟 */
export interface StatsConfig {
  blockCount: number;
  blockMinutes: number;
}

export const DEFAULT_STATS_CONFIG: Readonly<StatsConfig> = {
  blockCount: 20,
  blockMinutes: 10,
};

/** 配置缺失或非法时回退默认值；只接受正整数，避免把监控窗口配坏。 */
export function normalizeStatsConfig(raw?: Partial<StatsConfig> | null): StatsConfig {
  const positiveInt = (value: unknown, fallback: number): number => {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : fallback;
  };
  return {
    blockCount: positiveInt(raw?.blockCount, DEFAULT_STATS_CONFIG.blockCount),
    blockMinutes: positiveInt(raw?.blockMinutes, DEFAULT_STATS_CONFIG.blockMinutes),
  };
}

/**
 * 监控展示口径：面板红绿灯怎么判。
 *
 * errorRateThreshold：错误率超过这个百分比判红（默认 10）。
 * 0 表示只看「有没有错」，不设阈值 —— 任何错误率 > 0 都是黄，绿必须是 0。
 */
export interface MonitorConfig {
  errorRateThreshold: number;
}

export const DEFAULT_MONITOR_CONFIG: Readonly<MonitorConfig> = {
  errorRateThreshold: 10,
};

/** 归一化：阈值接受 0~100 的数字（含小数），非法值回退默认。 */
export function normalizeMonitorConfig(raw?: Partial<MonitorConfig> | null): MonitorConfig {
  const n = Number(raw?.errorRateThreshold);
  return {
    errorRateThreshold: Number.isFinite(n) && n >= 0 && n <= 100 ? n : DEFAULT_MONITOR_CONFIG.errorRateThreshold,
  };
}

/** 黏性会话缓存（学 cpa gateway/cache + routing：TTL 淘汰 + 容量上限，可配置）。 */
export interface StickyConfig {
  /** 是否把 sticky pin 落盘到 logs/sticky.json（重启后恢复会话绑定）。默认 false = 只留内存。 */
  persist: boolean;
  /** 会话 pin 空闲超时（秒）：距上次命中超过此值才重选实例。每次命中都会续期。默认 86400（1 天）。 */
  ttlSeconds: number;
  /** 缓存条目上限；达到后先清过期、再淘汰最旧（按 pinnedAt）。默认 10000。 */
  maxEntries: number;
  /**
   * 没有 `x-session-id` 的请求怎么处理。
   *
   *   - `true`（默认）：直接 400。让「客户端没发头」当场暴露。
   *   - `false`：照常服务，但走轮询选路、不读也不写 pin。
   *
   * 必须能关：pi 的上下文压缩、playground、curl 探活这类一次性请求根本不发
   * 这个头，硬拒绝会把正常功能打死（实测：pi 压缩 → 400 missing x-session-id）。
   * 放行不会污染黏性 —— 那条路根本不碰 pin。
   */
  requireSession: boolean;
}

export const DEFAULT_STICKY_CONFIG: Readonly<StickyConfig> = {
  persist: false,
  ttlSeconds: 86400,
  maxEntries: 10000,
  requireSession: true,
};

export function normalizeStickyConfig(raw?: Partial<StickyConfig> | null): StickyConfig {
  const positiveInt = (value: unknown, fallback: number): number => {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : fallback;
  };
  return {
    persist: raw?.persist === true,
    ttlSeconds: positiveInt(raw?.ttlSeconds, DEFAULT_STICKY_CONFIG.ttlSeconds),
    maxEntries: positiveInt(raw?.maxEntries, DEFAULT_STICKY_CONFIG.maxEntries),
    // 只有显式写 false 才放开；写错/没写都按严格的来
    requireSession: raw?.requireSession !== false,
  };
}

/**
 * 关键词匹配前的归一化：转小写，并把分隔符（下划线/连字符/空格）统一成空格。
 * 上游错误文本的写法五花八门 —— `invalid_api_key`、`invalid api key`、`Invalid-API-Key`
 * 都指同一件事。用户配一个关键词就都能命中，不必去猜上游的写法。
 */
export function normalizeForMatch(s: string): string {
  return s.toLowerCase().replace(/[_\-\s]+/g, " ");
}

/**
 * 冷却规则链：过滤掉无效条目，保留顺序（首个命中即用）。
 * 至少要有 status / keywords / minFails 之一，否则规则无匹配条件 → 丢弃。
 */
export function normalizeQuotaRules(raw: unknown): QuotaRule[] {
  if (!Array.isArray(raw)) return [];
  const out: QuotaRule[] = [];
  let idx = 0;
  for (const item of raw) {
    idx++;
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    const template = str(r.template);
    const instanceId = str(r.instanceId);
    if (!template && !instanceId) continue; // 没目标不生效，避免误扫全库
    const rule: QuotaRule = {
      name: str(r.name) ?? `quota-rule-${idx}`,
      enabled: r.enabled !== false,
      useRetryAfter: r.useRetryAfter !== false,
      force: r.force === true,
      maxTokens: Number.isFinite(Number(r.maxTokens))
        ? Math.max(1, Math.min(1024, Math.floor(Number(r.maxTokens)))) : 16,
      concurrency: Number.isFinite(Number(r.concurrency))
        ? Math.max(1, Math.min(6, Math.floor(Number(r.concurrency)))) : 2,
      intervalMs: Number.isFinite(Number(r.intervalMs)) && Number(r.intervalMs) >= 60000
        ? Math.floor(Number(r.intervalMs)) : 0,
    };
    if (template) rule.template = template;
    if (instanceId) rule.instanceId = instanceId;
    const pool = str(r.pool); if (pool) rule.pool = pool;
    const model = str(r.model); if (model) rule.model = model;
    const prompt = str(r.prompt); if (prompt) rule.prompt = prompt;
    out.push(rule);
  }
  return out;
}

export function normalizeCooldownRules(raw: unknown): CooldownRule[] {
  if (!Array.isArray(raw)) return [];
  const out: CooldownRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const status = Array.isArray(r.status)
      ? r.status.filter((s): s is number => Number.isSafeInteger(s) && s >= 100 && s <= 599)
      : undefined;
    const keywords = Array.isArray(r.keywords)
      ? r.keywords.filter((k): k is string => typeof k === "string" && k.length > 0).map(k => normalizeForMatch(k))
      : undefined;
    const minFails = Number.isSafeInteger(r.minFails) && (r.minFails as number) > 0 ? (r.minFails as number) : undefined;
    const templates = Array.isArray(r.templates)
      ? r.templates.filter((t): t is string => typeof t === "string" && t.length > 0).map(t => t.trim()).filter(Boolean)
      : undefined;
    // 无任何匹配条件 → 无法触发，丢弃（避免误伤）
    if (!status?.length && !keywords?.length && !minFails && !templates?.length) continue;
    const rule: CooldownRule = {};
    if (typeof r.name === "string" && r.name) rule.name = r.name;
    if (status?.length) rule.status = status;
    if (keywords?.length) rule.keywords = keywords;
    if (minFails) rule.minFails = minFails;
    if (templates?.length) rule.templates = [...new Set(templates)];
    if (r.action === "ban") rule.action = "ban";
    if (Number.isSafeInteger(r.cooldownMs) && (r.cooldownMs as number) >= 0) rule.cooldownMs = r.cooldownMs as number;
    if (r.strategy === "fixed" || r.strategy === "linear" || r.strategy === "exponential") rule.strategy = r.strategy;
    out.push(rule);
  }
  return out;
}

/** 出口：一对一的一条出站连接（等价于 new-api 渠道里的代理）。 */
export interface ExitConfig {
  /** 出口代理连接串（http://host:port[:user:pass] 或 socks5://host:port），
   *  或填「本机」= 用本机自身出口（直连，不走代理），或填 ECH。 */
  url: string;
  /** 出口来源：manual（手写直连代理）/ mihomo（listeners 自动扫）/ worker（IN-USER 虚拟出口） */
  source?: "manual" | "mihomo" | "worker";
  /** 由 worker-map 注入的虚拟出口（IN-USER worker），不是手写出口 */
  worker?: boolean;
  /** worker 出口所属的订阅（provider） */
  provider?: string;
  /** 协议类型，缺省按 url 推断。socks5 用于 socks5:// 开头的连接串 */
  type?: "http" | "socks5" | "ech" | "local";
  /** 是否启用；false 时该出口不参与解析 */
  isActive?: boolean;
  /** 不走代理的域名清单（逗号分隔），透传给 fetch 的 no-proxy */
  noProxy?: string;
}

/**
 * 代理池：一批出口的集合，可批量注入（上百条）。
 * 池内自有测试机制：连通性筛（exitHealth）+ 实例×出口额度筛（pairHealth）。
 */
export interface ProxyPoolConfig {
  /** 引用的出口名（exits 里的 key） */
  exits: string[];
  /** 由 worker-map 自动生成的订阅级池 */
  worker?: boolean;
  /** 是否启用 */
  isActive?: boolean;
  /** 选出口策略：random（默认）/ round-robin */
  strategy?: "random" | "round-robin";
  /** 传输失败时同请求内换出口重试次数（0-5，默认 1） */
  retryAttempts?: number;
  /** 不走代理的域名清单（逗号分隔），透传给 fetch 的 no-proxy */
  noProxy?: string;
}

/** 「本机」作为一个代理出口：不走代理，直接用本机自身出口。 */
export function isLocalProxy(u: string): boolean {
  const v = (u ?? "").trim().toLowerCase();
  return v === "" || v === "本机" || v === "direct" || v === "local";
}

/** ECH 出口：走本机 echproxy（绝对 URI 正向代理，DoH + ECH 由 echproxy 完成）。 */
export function isEchProxy(u: string): boolean {
  const v = (u ?? "").trim().toLowerCase();
  return v === "ech" || v === "ech直连" || v === "ech 直连";
}

/** 日志等级阈值（从小到大）：error < warn < info < debug。记录 ≥ 阈值的级别。 */
export type LogLevel = "off" | "error" | "warn" | "info" | "debug";
export const LOG_LEVELS: LogLevel[] = ["off", "error", "warn", "info", "debug"];
export function normalizeLogLevel(v: unknown): LogLevel {
  return LOG_LEVELS.includes(v as LogLevel) ? (v as LogLevel) : "info";
}

/** 冷却退避策略 */
export type CooldownStrategy = "fixed" | "linear" | "exponential";

/**
 * 一条冷却规则。匹配条件之间为「与」关系，规则之间按数组顺序「首个命中即用」。
 * 例：
 *   { name:"无效 key 隔离", status:[401], action:"ban" }
 *   { name:"余额不足", keywords:["insufficient balance"], cooldownMs:3600000 }
 *   { name:"出口被封", status:[502], minFails:3, cooldownMs:600000 }
 */
export interface CooldownRule {
  /** 规则名，只用于日志/面板展示 */
  name?: string;
  /** 命中这些 HTTP 状态码之一（不设 = 不看状态码） */
  status?: number[];
  /** 错误文本包含其中任一子串（不设 = 不看文本） */
  keywords?: string[];
  /** 连续失败次数达到该值才命中（不设 = 不看次数） */
  minFails?: number;
  /** 只对这些模板生效（模板名，如 opencodezen）；不设 = 所有模板 */
  templates?: string[];
  /** ban = 永久隔离（需人工解除）；不设则按 cooldownMs/strategy 冷却 */
  action?: "ban";
  /** 命中后的冷却时长（毫秒）；不设则用全局/模板的 cooldownMs */
  cooldownMs?: number;
  /** 命中后改用该退避策略 */
  strategy?: CooldownStrategy;
}

/** 轻量额度扫描规则：针对某个实例/模板，按池逐出口测额度并写入内存额度表 */
export interface QuotaRule {
  /** 规则名（日志/API 展示/手动触发用） */
  name?: string;
  /** 默认 true */
  enabled?: boolean;
  /** 匹配模板（template 下的启用且绑池实例）；与 instanceId 至少填一个 */
  template?: string;
  /** 指定实例（优先于 template） */
  instanceId?: string;
  /** 指定池（默认用实例的 proxyPool） */
  pool?: string;
  /** 测试模型（默认用模板/实例可用模型） */
  model?: string;
  /** 测试 prompt（默认 config.testPrompt / 「请只回复：OK」） */
  prompt?: string;
  /** 最大输出 token（默认 16，1..1024） */
  maxTokens?: number;
  /** 并发（默认 2，1..6） */
  concurrency?: number;
  /** 自动扫描间隔毫秒；0/不填 = 仅手动触发（最小 60000） */
  intervalMs?: number;
  /** true（默认）= 429 优先采用上游 retry-after 作为真实额度恢复时间 */
  useRetryAfter?: boolean;
  /** true = 连正在额度冷却中的出口也重扫（默认 false，省流量） */
  force?: boolean;
}

export interface AppConfig {
  bind: string;
  port: number;
  /** 本站 API 密钥（空 = 不鉴权，谁都能用）。本站只允许一个密钥。 */
  token: string;
  /** 面板登录开关：true 且设了 panelPassword 时，访问面板管理 API 需登录。 */
  panelLogin: boolean;
  /** 面板登录密码（空 = 即使开关打开也不拦截）。 */
  panelPassword: string;
  /** 自动检测升级开关：true 时面板定时向 GitHub 比对 main 提交并提示新版本（只检测，从不自动升级）。 */
  autoCheckUpgrade: boolean;
  /** 日志等级阈值：error=只记错误(5xx)；warn=错误+4xx(默认)；info=再加成功(2xx)；debug=最全。 */
  logLevel: LogLevel;
  /** 每日任务的全局默认（模板可用 templates.<name>.dailyTest 覆盖） */
  dailyTest: ResolvedDailyTest;
  /** 日志目录：相对项目根或绝对路径。以前这个字段只存在 config.json 里，
   *  运行时（AppConfig）不带着，所以重启后就回到默认 logs/。 */
  logPath: string;
  /** wreq 会话缓存上限（每个出口一个会话；越多越省重复建会话，但每个约 0.8MB）。默认 8 */
  sessionMax?: number;
  /** 默认模板名（裸模型名走它） */
  default: string;
  /** 选路策略：sticky（默认，同会话固定实例）/ round-robin（按请求分散）。config.json 里配。 */
  strategy: "sticky" | "round-robin";
  /** 实例失败冷却时长（毫秒） */
  cooldownMs: number;
  /** 配额/限流错误（429/402/403）的冷却时长（毫秒）；默认 5 分钟 */
  quotaCooldownMs?: number;
  /** 退避策略：linear = base*(1+N), exponential = base*2^N（封顶 cooldownMaxMs）。默认 linear */
  cooldownStrategy?: "fixed" | "linear" | "exponential";
  /** 指数退避上限（毫秒），防止冷却无限膨胀。默认 30 分钟 */
  cooldownMaxMs?: number;
  /** 出口连通失败后的冷却（毫秒）：失败即踢出池。默认 24 小时 */
  exitCooldownMs?: number;
  /**
   * 冷却规则链：按数组顺序匹配，首个命中即用；全不命中走默认退避。
   * 匹配条件（同一规则内为「与」关系）：
   *   status   — 命中这些 HTTP 状态码之一（不设 = 不看状态码）
   *   keywords — 错误文本包含其中任一子串（不设 = 不看文本）
   *   minFails — 连续失败次数达到该值才命中（不设 = 不看次数）
   * 动作：
   *   action=ban     — 永久隔离，需人工解除
   *   cooldownMs     — 命中后冷却该时长（不给则用全局 cooldownMs）
   *   strategy       — 命中后改用该退避策略（fixed/linear/exponential）
   */
  cooldownRules?: CooldownRule[];
  /** 轻量额度扫描规则（按模板/实例逐出口做额度统计；默认只手动触发） */
  quotaRules?: QuotaRule[];
  /** 面板「测试模型」默认发送的话（手配） */
  testPrompt?: string;
  /** 黏性会话缓存（学 cpa：TTL + 容量上限，可配置） */
  sticky: StickyConfig;
  /** 概览状态块窗口（默认 20 格 × 10 分钟） */
  stats: StatsConfig;
  /** 面板红绿灯口径（错误率阈值等） */
  monitor: MonitorConfig;
  templates: Record<string, TemplateConfig>;
  instances: InstanceConfig[];
  /** 出口表（key = 出口名），1:1 连接串 */
  exits: Record<string, ExitConfig>;
  /** 代理池（key = 池名），实例通过 proxyPool 引用 */
  proxyPools: Record<string, ProxyPoolConfig>;
}

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export function projectRoot(): string {
  return ROOT;
}

/** config.json 的绝对路径。 */
export function configPath(): string {
  return join(ROOT, "config.json");
}

/**
 * 读 config.json 原文（不做任何归一化 —— 调用方往往要原样改几个字段再写回）。
 *
 * 与 loadJson 的区别：loadJson 读的是任意 json 文件且失败时给兜底值；
 * 这里是专门读 config.json，读不出来就让异常抛出去（调用方通常要返回 500）。
 */
export function readConfigFile(): any {
  const p = configPath();
  let text: string;
  try {
    text = readFileSync(p, "utf8");
  } catch (e) {
    throw new ConfigParseError(p, `读不出来：${String((e as Error)?.message ?? e).slice(0, 160)}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new ConfigParseError(p, `JSON 语法错误：${String((e as Error)?.message ?? e).slice(0, 160)}`);
  }
}

/**
 * config.json 的串行化「读-改-写」。
 *
 * 面板的每个写接口都是「读 config.json → 改几个字段 → 写回」。两个请求同时进来时，
 * 各自读到同一份旧内容、各自改、各自写 —— 后写的把先写的整个覆盖掉，先写的改动
 * **静默丢失**（界面上表现为「我明明改了，怎么没生效」）。
 *
 * 这里把整段排成一条 promise 链：前一个写完，下一个才开始读。每次写看到的都是
 * 上一个写完之后的最新内容，改动不会互相覆盖。
 *
 * @param mutate 同步函数：收到 raw（config.json 原文），就地改它。
 *                返回值会透传给调用方（用于把算出来的结果带出来）。
 * @returns       mutate 的返回值（没返回则 undefined）
 *
 * 注意：mutate 必须是同步的 —— 链条靠 then 串起来，mutator 里 await 会占住锁，
 * 期间别的请求排队，且它看到的 raw 可能已经过期。
 */
let configWriteChain: Promise<unknown> = Promise.resolve();

export async function updateConfigFile(mutate: (raw: any) => any, path?: string): Promise<any> {
  const run = configWriteChain.then(() => {
    const raw = path ? JSON.parse(readFileSync(path, "utf8")) : readConfigFile();
    const result = mutate(raw);
    // mutate 返回 Response = 「校验没过，中止」——不写盘，把 Response 透传给调用方。
    // 这样 handler 里原来的 `return json(404, ...)` 能原样保留在 mutate 回调里。
    if (!(result instanceof Response)) writeConfigFile(raw, path);
    return result;
  });
  // 链条本身不能被一次失败打断 —— 否则后续所有写都会跟着 reject。
  configWriteChain = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * 原子写 config.json（或指定的其它 json 文件）。
 *
 * 直接 writeFileSync 会先把目标文件截断，再写内容 —— 中途进程被杀或磁盘写满，
 * config.json 就停在半截 JSON 上。这个文件存着全部密钥与实例配置，损坏等于全丢。
 *
 * 改成：先写同目录的临时文件，写完再 rename 覆盖。同一文件系统内的 rename 是
 * 原子操作，读者要么看到旧的完整文件，要么看到新的完整文件，不会看到半截。
 * 临时文件必须与目标同目录 —— 跨文件系统 rename 会失败。
 *
 * @param raw   要写的对象（按 2 空格缩进序列化）
 * @param path  目标路径，默认 config.json
 */
export function writeConfigFile(raw: unknown, path?: string): void {
  const target = path ?? configPath();
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmp, JSON.stringify(raw, null, 2));
    renameSync(tmp, target);
  } catch (e) {
    // 写失败就清掉临时文件，别留垃圾在项目目录里
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

/**
 * 配置文件读不出来 / 解析不了。
 *
 * 与「文件不存在」严格区分：首次运行没有 config.json 是正常的，静默用默认值；
 * 文件**在**但坏了是事故，必须抛出去让上层知道 —— 绝不能换成空对象接着跑。
 */
export class ConfigParseError extends Error {
  readonly path: string;
  readonly reason: string;
  constructor(path: string, reason: string) {
    super(`配置文件解析失败 ${path}：${reason}`);
    this.name = "ConfigParseError";
    this.path = path;
    this.reason = reason;
  }
}

/**
 * 读任意 json 文件。
 *
 * 文件**不存在** → 返回 fallback（首次运行没有 config.json 是正常的）。
 * 文件**在**但读不出来 / JSON 语法错 → 抛 ConfigParseError。
 *
 * 以前这里一律 `catch { return fallback }`，于是 config.json 少一个逗号 →
 * 拿到 `{}` → loadConfig 得到 0 实例 0 模板 → 热重载「成功」把空配置换上 →
 * 服务照常接请求但全部 503，日志里只有一行看起来完全正常的
 * `config_reload instances=0 templates=0`。错误被吞在离事故现场最远的地方。
 */
export function loadJson<T>(name: string, fallback: T): T {
  return loadJsonAt(join(ROOT, name), fallback);
}

/** loadJson 的绝对路径版（测试用；生产代码走 loadJson(name)） */
export function loadJsonAt<T>(p: string, fallback: T): T {
  let text: string;
  try {
    text = readFileSync(p, "utf8");
  } catch (e) {
    // 只有「文件不存在」算正常缺失；权限不足、磁盘故障等一律上报
    if ((e as { code?: string } | null)?.code === "ENOENT") return fallback;
    throw new ConfigParseError(p, `读不出来：${String((e as Error)?.message ?? e).slice(0, 160)}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new ConfigParseError(p, `JSON 语法错误：${String((e as Error)?.message ?? e).slice(0, 160)}`);
  }
}

/**
 * 热重载护栏：新配置解析出 0 个实例，而旧配置还有实例 → 拒绝替换。
 *
 * 为什么这算事故：合法的「把实例全删了」不存在 —— 面板上的「停用」只是把
 * `enabled` 置 false，实例条目仍然留在 config.json 里。所以「0 实例」几乎只能
 * 是 config.json 被写坏 / 被清空 / 读到了错的文件。
 *
 * 抛错而不是替换：上层（server.ts 的 syncConfigIfChanged）会记 error 日志并把
 * 错误挂到 /api/config 上，旧配置继续服务。宁可保持旧状态 + 大声报错，
 * 也不要「看起来热重载成功，实际上一个实例都没了」。
 */
export function assertInstancesSurvived(prevCount: number, next: { instances?: unknown[] }): void {
  const nextCount = next.instances?.length ?? 0;
  if (prevCount > 0 && nextCount === 0) {
    throw new Error(
      `新配置解析出 0 个实例（旧配置 ${prevCount} 个），拒绝热替换 —— config.json 疑似被写坏或被清空`,
    );
  }
}

/** 读 config.json，缺失字段用默认值兜底。 */
/** 按连接串推断出口类型。 */
export function exitTypeOf(url: string): "http" | "socks5" | "ech" | "local" {
  const u = (url ?? "").trim().toLowerCase();
  if (isEchProxy(u)) return "ech";
  if (isLocalProxy(u)) return "local";
  if (u.startsWith("socks")) return "socks5";
  return "http";
}

/**
 * 归一化出口表。兼容旧格式：旧 `proxyPools` 里带 proxyUrl/proxies 的单值条目
 * 会被当作同名出口迁移进来（读取侧兼容，不强制改盘）。
 */
export function normalizeExits(raw: any): Record<string, ExitConfig> {
  const out: Record<string, ExitConfig> = {};
  const add = (name: string, v: any) => {
    if (!v || typeof v !== "object") return;
    const rawUrl = typeof v.url === "string" ? v.url
      : typeof v.proxyUrl === "string" ? v.proxyUrl
      : Array.isArray(v.proxies) && typeof v.proxies[0] === "string" ? v.proxies[0] : "";
    const url = rawUrl.trim() || "本机";
    const t = v.type === "socks5" || v.type === "ech" || v.type === "local" || v.type === "http" ? v.type : undefined;
    out[name] = {
      url,
      type: t ?? exitTypeOf(url),
      isActive: v.isActive === undefined ? true : v.isActive === true,
      noProxy: typeof v.noProxy === "string" ? v.noProxy : "",
      source: "manual",
    };
  };
  for (const [name, v] of Object.entries((raw?.exits ?? {}) as Record<string, any>)) add(name, v);
  // 旧格式兼容：单值 proxyPools → 出口
  for (const [name, v] of Object.entries((raw?.proxyPools ?? {}) as Record<string, any>)) {
    if (out[name]) continue;
    const isLegacySingle = v && typeof v === "object" && !Array.isArray((v as any).exits) &&
      (typeof (v as any).proxyUrl === "string" || Array.isArray((v as any).proxies));
    if (isLegacySingle) add(name, v);
  }
  return out;
}

/**
 * 归一化代理池（新格式：exits 数组引用出口）。
 * 旧格式单值条目（proxyUrl/proxies）不再算池 —— 已由 normalizeExits 当作出口。
 */
export function normalizeProxyPools(raw: any): Record<string, ProxyPoolConfig> {
  const out: Record<string, ProxyPoolConfig> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [name, v] of Object.entries(raw as Record<string, any>)) {
    if (!v || typeof v !== "object") continue;
    // 手写的禁用项可以只写 isActive:false（exits 由 worker-map 补全）
    const hasExits = Array.isArray(v.exits);
    if (!hasExits && v.isActive !== false) continue;
    const exits = hasExits ? [...new Set(
      (v.exits as any[]).filter((x): x is string => typeof x === "string" && x.trim().length > 0).map(x => x.trim()),
    )] : [];
    const retry = Number(v.retryAttempts);
    out[name] = {
      exits,
      isActive: v.isActive === undefined ? true : v.isActive === true,
      strategy: v.strategy === "round-robin" ? "round-robin" : "random",
      retryAttempts: Number.isFinite(retry) && retry >= 0 && retry <= 5 ? Math.floor(retry) : 1,
      noProxy: typeof v.noProxy === "string" ? v.noProxy : "",
    };
  }
  return out;
}

/**
 * 旧格式 config 的 `providers` → 新格式的 `templates` + `instances`。
 *
 * 旧格式里 providers 是 `{ [模板名]: { upstream, api_key, proxy, enabled, models } }`，
 * 新格式拆成 templates（供应商定义）+ instances（具体出口与凭据）。
 * 转换规则：
 *   - 模板名 zen / opencodezen → type=opencodezen，其余 → type=openai
 *   - upstream 兼容两种写法：upstream ?? base_url
 *   - 每个旧 provider 生成一个实例：id = `${name}-default`，api_key → apiKey
 *
 * @param raw                 config.json 原文
 * @param templates           目标模板集（会被就地写入旧 provider 的模板）
 * @param instances           目标实例集（可能被追加旧 provider 的实例）
 * @param addProviderInstances 旧 provider 是否要生成实例。
 *        loadConfig 传 false（已有实例时不重复加）；resetConfigFromExample 传 true
 *        （要把带密钥的旧实例保留下来）。
 */
export function convertLegacyProviders(
  raw: any,
  templates: Record<string, any>,
  instances: any[],
  addProviderInstances: boolean,
): void {
  for (const [name, p] of Object.entries<any>(raw.providers ?? {})) {
    templates[name] = {
      type: name === "zen" || name === "opencodezen" ? "opencodezen" : "openai",
      upstream: p.upstream ?? p.base_url,
      user_agent: p.user_agent,
      models: p.models,
    };
    if (addProviderInstances) {
      instances.push({
        id: `${name}-default`, template: name, name,
        enabled: p.enabled === true, proxy: p.proxy, apiKey: p.api_key,
      });
    }
  }
}

/**
 * 把 worker-map.json 的节点注入成「虚拟出口」+ 订阅级代理池。
 *
 * 出口名 = mihomo 节点名；url = http://uN:pass@127.0.0.1:10030。
 * 这样 myrelay 现有的出口/池/额度逻辑（forceExit、pairHealth）直接复用，
 * 不用为 IN-USER 另造一套。
 */
export function mergeWorkerMap(
  exits: Record<string, ExitConfig>,
  pools: Record<string, ProxyPoolConfig>,
): void {
  const wm = loadWorkerMap();
  if (!wm || !wm.nodes.length) return;
  const byProvider: Record<string, string[]> = {};
  for (const n of wm.nodes) {
    // 节点名跨订阅会重复（NoMoreWalls 与 ermaozi 有 189 个同名）→ 出口名用 provider/name
    const key = `${n.provider}/${n.name}`;
    if (!exits[key]) {
      exits[key] = {
        url: workerUrl(wm, n.user),
        type: "http",
        isActive: true,
        noProxy: "",
        source: "worker",
        worker: true,
        provider: n.provider,
      };
    }
    (byProvider[n.provider] ??= []).push(key);
  }
  for (const [provider, names] of Object.entries(byProvider)) {
    if (pools[provider]) {
      // 已存在的池（例如在 config.json 里手写了 isActive:false）不覆盖，
      // 但 exits 为空时补全（否则列表里看不到成员）
      if (!pools[provider].exits?.length) pools[provider].exits = names;
      continue;
    }
    pools[provider] = {
      exits: names,
      isActive: true,
      strategy: "random",
      retryAttempts: 1,
      noProxy: "",
      worker: true,
    };
  }
}

/**
 * 解析 mihomo config.yaml 的 `listeners:` 块（行级，无 yaml 依赖）。
 * 返回 [{ name, port, proxy }]，proxy = 该监听器固定的出站节点名。
 */
export function parseMihomoListeners(text: string): { name: string; port: number; proxy: string }[] {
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
 * 出口 = mihomo listeners（自动扫，不再手配）。
 * 读 mihomo config.yaml 的 listeners 块，每个 listener 一个出口：
 *   name = listener 名；url = http://<host>:<port>。
 * worker listener（IN-USER）不是出口，跳过。
 */
export function mergeMihomoListeners(raw: any, exits: Record<string, ExitConfig>): void {
  const s = raw?.mihomoSync ?? {};
  const path = typeof s.path === "string" && s.path.trim() ? s.path.trim() : "/etc/mihomo/config.yaml";
  const host = typeof s.host === "string" && s.host.trim() ? s.host.trim() : "127.0.0.1";
  let text: string;
  if (s.mode === "url") {
    // 远程：读 /api/mihomo/scan 拉回来的缓存（loadConfig 是同步的，不能在这里 fetch）
    const cache = join(projectRoot(), "mihomo-config.cache");
    if (!existsSync(cache)) return;
    try { text = readFileSync(cache, "utf8"); } catch { return; }
  } else {
    if (!existsSync(path)) return;
    try { text = readFileSync(path, "utf8"); } catch { return; }
  }
  for (const l of parseMihomoListeners(text)) {
    if (!l.name || !l.port) continue;
    if (l.name === "worker") continue;   // worker 端口是 IN-USER 入口，不是出口
    if (exits[l.name]) continue;          // 已有（手写或 worker）不覆盖
    exits[l.name] = { url: `http://${host}:${l.port}`, type: "http", isActive: true, noProxy: "", source: "mihomo" };
  }
}

export function loadConfig(): AppConfig {
  const raw = loadJson<any>("config.json", {});

  // 兼容旧格式 providers：转成 templates + instances
  let templates: Record<string, TemplateConfig> = raw.templates ?? {};
  let instances: InstanceConfig[] = raw.instances ?? [];
  if (!templates || Object.keys(templates).length === 0) {
    // 旧格式 providers → 模板 + 实例。已有实例时不再生成旧 provider 的实例（避免重复）。
    convertLegacyProviders(raw, templates, instances, instances.length === 0);
  }

  const defaultName = raw.default ?? Object.keys(templates)[0] ?? "";
  // 若某个模板没有任何实例，补一个默认实例
  for (const [name] of Object.entries(templates)) {
    if (!instances.some(i => i.template === name)) {
      instances.push({ id: `${name}-default`, template: name, name, enabled: false });
    }
  }

  const exitsWithWorker = normalizeExits(raw);
  const poolsWithWorker = normalizeProxyPools(raw.proxyPools);
  mergeMihomoListeners(raw, exitsWithWorker);
  mergeWorkerMap(exitsWithWorker, poolsWithWorker);

  return {
    bind: raw.bind ?? "127.0.0.1",
    port: raw.port ?? 8787,
    token: raw.token ?? "",
    panelLogin: raw.panelLogin === true,
    panelPassword: raw.panelPassword ?? "",
    autoCheckUpgrade: raw.autoCheckUpgrade === true,
    logLevel: normalizeLogLevel(raw.logLevel),
    dailyTest: normalizeDailyTest(raw.dailyTest),
    logPath: typeof raw.logPath === "string" && raw.logPath.trim() ? raw.logPath.trim() : "logs",
    sessionMax: Number.isFinite(Number(raw.sessionMax)) && Number(raw.sessionMax) > 0
      ? Math.max(1, Math.min(4096, Math.floor(Number(raw.sessionMax)))) : 8,
    default: defaultName,
    strategy: raw.strategy === "round-robin" ? "round-robin" : "sticky",
    cooldownMs: raw.cooldownMs ?? 30000,
    quotaCooldownMs: raw.quotaCooldownMs ?? 300000,
    cooldownStrategy: ["fixed","linear","exponential"].includes(raw.cooldownStrategy) ? raw.cooldownStrategy : "linear",
    cooldownMaxMs: raw.cooldownMaxMs ?? 1800000,
    exitCooldownMs: Number.isFinite(Number(raw.exitCooldownMs)) && Number(raw.exitCooldownMs) > 0
      ? Math.floor(Number(raw.exitCooldownMs)) : 86400000,
    cooldownRules: normalizeCooldownRules(raw.cooldownRules),
    quotaRules: normalizeQuotaRules(raw.quotaRules),
    testPrompt: typeof raw.testPrompt === "string" ? raw.testPrompt : "",
    sticky: normalizeStickyConfig(raw.sticky),
    stats: normalizeStatsConfig(raw.stats),
    monitor: normalizeMonitorConfig(raw.monitor),
    templates,
    instances,
    exits: exitsWithWorker,
    proxyPools: poolsWithWorker,
  };
}

/**
 * 启动期的配置体检（纯函数，便于单测）。
 *
 * 规则：
 *   - config.json **不存在** → 首次运行，0 实例是正常的（面板里加实例）。
 *   - config.json **存在**但解析出 0 实例 → 事故，拒绝启动。
 *
 * 为什么「存在 + 0 实例」必是事故：面板上的「停用」只把 `enabled` 置 false，
 * 实例条目仍然留在文件里；正常操作不可能把所有条目都删干净。
 */
export function assertStartupSane(configExisted: boolean, next: { instances?: unknown[] }): void {
  if (!configExisted) return;
  if ((next.instances?.length ?? 0) > 0) return;
  throw new Error(
    "config.json 解析出 0 个实例 —— 文件在，但内容不像一份配置",
  );
}

/**
 * 启动时读配置：**坏就抛、空就抛**，绝不带着一份「看起来能跑」的空配置起来。
 *
 * 与热重载的区别：热重载有旧配置可以继续用，所以只记错不退出；
 * 启动时没有旧配置，只能大声失败 —— supervisor 会把它标成 FATAL，
 * `bridge.err.log` 里留一行能直接看懂的原因。
 *
 * @returns existed = config.json 原本是否存在（不存在说明是首次运行）
 */
export function loadConfigForStartup(): { cfg: AppConfig; existed: boolean } {
  const existed = existsSync(configPath());
  const cfg = loadConfig();
  assertStartupSane(existed, cfg);
  return { cfg, existed };
}

/**
 * 模板初始化 / 恢复默认设置。
 *
 * 把 `templates` 重设为 config.example.json 的默认集，但**绝不覆盖有真实密钥或
 * 已启用的实例**：这些实例连同其模板（若不在默认集）一起记回，未启用的空壳
 * 实例重置为默认（禁用、空密钥）。旧格式 `providers` 一并转换。
 *
 * 注意：本函数**不做备份**，返回新配置对象；调用方必须先备份 config.json。
 */
export function resetConfigFromExample(raw: any, example: any): {
  config: any;
  preserved: string[];
  dropped: string[];
  templates: number;
} {
  // 旧格式 providers → 模板 + 实例（用于记回带密钥的）
  const oldTemplates: Record<string, any> = {};
  const oldInstances: any[] = Array.isArray(raw.instances) ? [...raw.instances] : [];
  convertLegacyProviders(raw, oldTemplates, oldInstances, true);

  const newTemplates: Record<string, any> = {};
  for (const [name, t] of Object.entries<any>(example.templates ?? {})) newTemplates[name] = structuredClone(t);

  const isRealKey = (k: any) => {
    const s = String(k ?? "").trim();
    return s && s !== "YOUR_KEY" && !/^YOUR_/.test(s);
  };

  const kept: any[] = [];
  const preserved: string[] = [];
  const dropped: string[] = [];
  for (const inst of oldInstances) {
    const key = isRealKey(inst.apiKey ?? inst.api_key) ? String(inst.apiKey ?? inst.api_key) : "";
    // 无密钥但启用且模板为免密钥（noKeyRequired）时也视为有效
    const ownTpl = oldTemplates[inst.template] ?? raw.templates?.[inst.template] ?? example.templates?.[inst.template];
    const noKey = ownTpl?.noKeyRequired === true;
    const active = !!key || (inst.enabled === true && noKey);
    const id = inst.id ?? `${inst.template}-default`;
    if (!active) { dropped.push(id); continue; }
    // 记住带密钥/启用的实例：若其模板不在默认集，把旧模板一并记回
    if (!newTemplates[inst.template] && ownTpl) {
      newTemplates[inst.template] = structuredClone(ownTpl);
    }
    kept.push({ ...inst, apiKey: key });
    preserved.push(id);
  }
  // 每个模板补一个默认（禁用）实例
  for (const name of Object.keys(newTemplates)) {
    if (!kept.some(i => i.template === name)) kept.push({ id: `${name}-default`, template: name, name, enabled: false, apiKey: "" });
  }

  const config: any = { ...raw, templates: newTemplates, instances: kept };
  delete config.providers;
  const names = Object.keys(newTemplates);
  if (config.default && !newTemplates[config.default]) config.default = names[0] ?? "";
  return { config, preserved, dropped, templates: names.length };
}
