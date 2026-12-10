import { readFileSync } from "node:fs";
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

export interface TemplateConfig {
  /** 模板类型：opencodezen / openai / cloudflare；未来 workbuddy / qoder */
  type: "opencodezen" | "openai" | "cloudflare" | "codebuddy" | "qoder" | "anthropic" | "codex" | "trae" | "cursor" | "dumate";
  /**
   * 该上游需要哪些凭据字段（面板据此特化表单）。
   * 不给则默认只要 apiKey。例：cloudflare 要 accountId + apiKey；qoder 要 PAT。
   */
  fields?: CredentialField[];
  /** 获取密钥的页面，面板显示成链接 */
  keyUrl?: string;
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
  /** 引用命名代理池（proxyPools 里的 key）。优先于内联 proxies/proxy */
  proxyPool?: string;
  /** 账号池（opencode 免费层留空 = Bearer public）。多个则按策略轮换 */
  apiKeys?: string[];
  /** 该实例禁用的模型（不对外提供）；空 = 全部开放。颗粒度是实例级，不是网关级 */
  disabledModels?: string[];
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

/** 黏性会话缓存（学 cpa gateway/cache + routing：TTL 淘汰 + 容量上限，可配置）。 */
export interface StickyConfig {
  /** 会话 pin 有效期（秒）。超过后该会话重选实例并刷新 pin。默认 300（5 分钟）。 */
  ttlSeconds: number;
  /** 缓存条目上限；达到后淘汰最旧（按 pinnedAt）。默认 1000。 */
  maxEntries: number;
}

export const DEFAULT_STICKY_CONFIG: Readonly<StickyConfig> = {
  ttlSeconds: 300,
  maxEntries: 1000,
};

export function normalizeStickyConfig(raw?: Partial<StickyConfig> | null): StickyConfig {
  const positiveInt = (value: unknown, fallback: number): number => {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : fallback;
  };
  return {
    ttlSeconds: positiveInt(raw?.ttlSeconds, DEFAULT_STICKY_CONFIG.ttlSeconds),
    maxEntries: positiveInt(raw?.maxEntries, DEFAULT_STICKY_CONFIG.maxEntries),
  };
}

/** 命名代理池：跨实例复用的代理集合。 */
export interface ProxyPoolConfig {
  /** 出口代理连接串（http://host:port[:user:pass] 或 socks5://host:port），
   *  或填「本机」= 用本机自身出口（直连，不走代理）。 */
  proxyUrl?: string;
  /** 协议类型，缺省 http。socks5 用于 socks5:// 开头的连接串 */
  type?: "http" | "socks5";
  /** 是否启用；false 时该池不参与解析（对应 9router 的 isActive） */
  isActive?: boolean;
  /** 不走代理的域名清单（逗号分隔），透传给 fetch 的 no-proxy */
  noProxy?: string;
}

/** 「本机」作为一个代理出口：不走代理，直接用本机自身出口。 */
export function isLocalProxy(u: string): boolean {
  const v = (u ?? "").trim().toLowerCase();
  return v === "" || v === "本机" || v === "direct" || v === "local";
}

/** ECH 直连出口：不走代理，用 curl-ech（DoH + ECH）直连目标。 */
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
  /**
   * 对外状态码改写（key=原始状态码字符串，value=对外状态码）。
   * 网关记账/冷却/日志始终用原始状态码；只改写给客户端的响应码。
   * 典型：{"429":503} —— 上游限流内部照记 429，对外报 503（瞬时网络问题，引导 agent 退避重试）。
   * 空 = 不改写。
   */
  errorStatusMap?: Record<string, number>;
  /** 面板「测试模型」默认发送的话（手配） */
  testPrompt?: string;
  /** 黏性会话缓存（学 cpa：TTL + 容量上限，可配置） */
  sticky: StickyConfig;
  /** 概览状态块窗口（默认 20 格 × 10 分钟） */
  stats: StatsConfig;
  templates: Record<string, TemplateConfig>;
  instances: InstanceConfig[];
  /** 命名代理池（key = 池名），实例通过 proxyPool 引用 */
  proxyPools?: Record<string, ProxyPoolConfig>;
}

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export function projectRoot(): string {
  return ROOT;
}

export function loadJson<T>(name: string, fallback: T): T {
  const p = join(ROOT, name);
  try {
    return JSON.parse(readFileSync(p, "utf8")) as T;
  } catch {
    return fallback;
  }
}

/** 读 config.json，缺失字段用默认值兜底。 */
/** 归一化对外状态码改写表：只接受 4xx/5xx → 4xx/5xx 整数，其它丢弃。 */
export function normalizeErrorStatusMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [from, to] of Object.entries(raw as Record<string, unknown>)) {
    const code = Number(from);
    const target = Number(to);
    if (!Number.isInteger(code) || code < 400 || code > 599) continue;
    if (!Number.isInteger(target) || target < 400 || target > 599) continue;
    out[String(code)] = target;
  }
  return out;
}
/**
 * 归一化代理池。一个池 = 一条出口代理连接串（参考 9router 的 proxy-pool 模型）。
 * 兼容旧格式 { proxies: string[], strategy } → 取第一条作为 proxyUrl。
 */
export function normalizeProxyPools(raw: any): Record<string, ProxyPoolConfig> {
  const out: Record<string, ProxyPoolConfig> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [name, v] of Object.entries(raw as Record<string, any>)) {
    if (!v || typeof v !== "object") continue;
    const proxyUrl = typeof v.proxyUrl === "string"
      ? v.proxyUrl.trim()
      : Array.isArray(v.proxies) && typeof v.proxies[0] === "string" ? v.proxies[0].trim() : "";
    // 空 = 本机直连出口
    const url = proxyUrl || "本机";
    out[name] = {
      proxyUrl: url,
      type: v.type === "socks5" ? "socks5" : "http",
      isActive: v.isActive === undefined ? true : v.isActive === true,
      noProxy: typeof v.noProxy === "string" ? v.noProxy : "",
    };
  }
  return out;
}

export function loadConfig(): AppConfig {
  const raw = loadJson<any>("config.json", {});

  // 兼容旧格式 providers：转成 templates + instances
  let templates: Record<string, TemplateConfig> = raw.templates ?? {};
  let instances: InstanceConfig[] = raw.instances ?? [];
  if (!templates || Object.keys(templates).length === 0) {
    for (const [name, p] of Object.entries<any>(raw.providers ?? {})) {
      templates[name] = {
        type: name === "zen" || name === "opencodezen" ? "opencodezen" : "openai",
        upstream: p.upstream ?? p.base_url,
        user_agent: p.user_agent,
        models: p.models,
      };
      if (instances.length === 0) {
        instances.push({
          id: `${name}-default`, template: name, name, enabled: p.enabled === true,
          proxy: p.proxy, apiKey: p.api_key,
        });
      }
    }
  }

  const defaultName = raw.default ?? Object.keys(templates)[0] ?? "";
  // 若某个模板没有任何实例，补一个默认实例
  for (const [name] of Object.entries(templates)) {
    if (!instances.some(i => i.template === name)) {
      instances.push({ id: `${name}-default`, template: name, name, enabled: false });
    }
  }

  return {
    bind: raw.bind ?? "127.0.0.1",
    port: raw.port ?? 8787,
    token: raw.token ?? "",
    panelLogin: raw.panelLogin === true,
    panelPassword: raw.panelPassword ?? "",
    autoCheckUpgrade: raw.autoCheckUpgrade === true,
    logLevel: normalizeLogLevel(raw.logLevel),
    default: defaultName,
    strategy: raw.strategy === "round-robin" ? "round-robin" : "sticky",
    cooldownMs: raw.cooldownMs ?? 30000,
    quotaCooldownMs: raw.quotaCooldownMs ?? 300000,
    cooldownStrategy: ["fixed","linear","exponential"].includes(raw.cooldownStrategy) ? raw.cooldownStrategy : "linear",
    cooldownMaxMs: raw.cooldownMaxMs ?? 1800000,
    errorStatusMap: normalizeErrorStatusMap(raw.errorStatusMap),
    testPrompt: typeof raw.testPrompt === "string" ? raw.testPrompt : "",
    sticky: normalizeStickyConfig(raw.sticky),
    stats: normalizeStatsConfig(raw.stats),
    templates,
    instances,
    proxyPools: normalizeProxyPools(raw.proxyPools),
  };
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
  for (const [name, p] of Object.entries<any>(raw.providers ?? {})) {
    const t = {
      type: name === "zen" || name === "opencodezen" ? "opencodezen" : "openai",
      upstream: p.upstream ?? p.base_url,
      user_agent: p.user_agent,
      models: p.models,
    };
    oldTemplates[name] = t;
    oldInstances.push({ id: `${name}-default`, template: name, name, enabled: p.enabled === true, proxy: p.proxy, apiKey: p.api_key });
  }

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
