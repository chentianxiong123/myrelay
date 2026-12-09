/**
 * 网关选路层 —— 只管三件事（网关自身，不碰模型管理）：
 *   1. 会话 (session)：请求的身份 key
 *   2. 黏性 (sticky)：session → 实例 的绑定（同一会话固定一个出口 IP / 身份，避免同一对话身份漂移被风控盯上；
 *      注意这跟 prompt cache 无关 —— session id 由客户端身份派生，跟走哪个实例无关）
 *   3. 健康 (health)：实例级失败冷却；黏性绑到坏实例时会解绑重选
 *
 * 策略只有两种（在 config.json 里配，不暴露到面板）：
 *   sticky      —— 默认，同一会话固定一个实例
 *   round-robin —— 同类出口的复制，按请求分散 IP
 *
 * 实例来自同一模板的多个实现（如 opencodezen 的匿名直连 / ipv4 / ipv6）。
 */
import type { InstanceConfig, StickyConfig } from "./config.ts";

export type Strategy = "round-robin" | "sticky";

interface HealthState {
  /** 冷却到期时间戳；0 = 健康 */
  cooldownUntil: number;
  fails: number;
}

/** 黏性 pin（学 cpa PinEntry）：会话 → 实例 + 打 pin 时间戳；failed=true 表示 pin 的实例刚故障，待迁移 */
export interface StickyEntry {
  instanceId: string;
  pinnedAt: number;
  failed?: boolean;
}

export class Gateway {
  private sticky = new Map<string, StickyEntry>();   // session → {instanceId, pinnedAt}
  private health = new Map<string, HealthState>(); // instance id → 健康
  private rrIndex = 0;
  private keyIdx = new Map<string, number>();    // instance id → 账号池轮询位置
  private proxyIdx = new Map<string, number>();  // instance id → 代理池轮询位置
  private stickyCfg: StickyConfig;

  constructor(
    public strategy: Strategy = "sticky",
    public cooldownMs: number = 30000,
    sticky?: Partial<StickyConfig>,
    seedSticky?: Map<string, StickyEntry>,
    public quotaCooldownMs: number = 3600000,
    public cooldownStrategy: "fixed" | "linear" | "exponential" = "linear",
    public cooldownMaxMs: number = 1800000,
  ) {
    this.stickyCfg = { ttlSeconds: 300, maxEntries: 1000, ...sticky };
    // 热重载时把旧网关的会话绑定搬过来，避免 reload 后会话重选（身份漂移被风控盯）
    if (seedSticky && seedSticky.size) this.sticky = new Map(seedSticky);
  }

  /** 导出 sticky 快照（供热重载保留会话绑定） */
  get stickyMap(): Map<string, StickyEntry> { return this.sticky; }

  /** 当前健康（未冷却）的实例 */
  healthy(instances: InstanceConfig[]): InstanceConfig[] {
    const now = Date.now();
    const out = instances.filter(i => {
      if (i.enabled !== true) return false;
      const h = this.health.get(i.id);
      return !h || h.cooldownUntil <= now;
    });
    // 全部冷却时，放行全部（避免全挂）—— 这是网关兜底，不是模型健康管理
    return out.length ? out : instances.filter(i => i.enabled === true);
  }

  /** 失败惩罚权重：0 次失败 = 1，N 次失败 = 1/(1+N)。失败越多 → 权重越低 → 越不调用 */
  private weightOf(h: HealthState | undefined): number {
    if (!h || h.fails <= 0) return 1;
    return 1 / (1 + h.fails);
  }

  /**
   * 加权轮询选一个（按失败惩罚权重）。
   * 全部权重相等（都没失败）= 普通轮询（每实例均分）；
   * 有失败的实例权重低 → 占的权重空间小 → 被抽中的频率按比例下降（失败越多越不调用）。
   */
  private pickWeighted(pool: InstanceConfig[]): InstanceConfig {
    const weights = pool.map(i => this.weightOf(this.health.get(i.id)));
    const total = weights.reduce((a, b) => a + b, 0);
    if (total <= 0) return pool[0];
    let pos = this.rrIndex % total;
    this.rrIndex++;
    for (let k = 0; k < pool.length; k++) {
      if (pos < weights[k]) return pool[k];
      pos -= weights[k];
    }
    return pool[pool.length - 1];
  }

  /** 打 pin：容量满则淘汰最旧（按 pinnedAt），再写入并刷新时间戳 */
  private pin(session: string, instanceId: string): void {
    const now = Date.now();
    if (!this.sticky.has(session) && this.sticky.size >= this.stickyCfg.maxEntries) {
      let oldestKey: string | undefined;
      let oldestAt = Infinity;
      for (const [k, v] of this.sticky) {
        if (v.pinnedAt < oldestAt) { oldestAt = v.pinnedAt; oldestKey = k; }
      }
      if (oldestKey !== undefined) this.sticky.delete(oldestKey);
    }
    this.sticky.set(session, { instanceId, pinnedAt: now });
  }

  /**
   * 为一个会话挑实例：
   *   sticky：pin 在 TTL 内且实例仍健康 → 沿用并刷新 pin；否则从健康实例里选一个并打 pin（学 cpa）
   *   round-robin：每次按轮次序选，不记黏性
   */
  select(session: string, instances: InstanceConfig[]): InstanceConfig | null {
    const pool = this.healthy(instances);
    if (pool.length === 0) return null;
    let chosen: InstanceConfig;
    if (this.strategy === "round-robin") {
      // 加权轮询：都健康 = 普通轮询；有失败的实例权重低 → 抽中少
      chosen = this.pickWeighted(pool);
    } else {
      const bound = this.sticky.get(session);
      // 黏性「一直」：已有 pin（未失败）且实例仍健康 → 沿用并续期，永久黏住，不回去试坏的
      const inst = bound && !bound.failed ? pool.find(i => i.id === bound.instanceId) : undefined;
      if (inst) {
        this.sticky.set(session, { instanceId: inst.id, pinnedAt: Date.now() });
        chosen = inst;
      } else {
        // 新会话 / 故障待迁移（bound.failed，或 pin 实例已不在健康池）→ 加权轮询下一个（失败越多越少抽中）+ 打 pin（永久黏住）
        chosen = this.pickWeighted(pool);
        this.pin(session, chosen.id);
      }
    }
    return chosen;
  }

  /** 配额/限流错误（429/402/403）：额度耗尽或限流，隔离更久，避免反复打到没额的出口 */
  static isQuotaError(status?: number): boolean {
    return status === 429 || status === 402 || status === 403;
  }

  /**
   * 实例失败 → 冷却；若它是当前会话黏性绑定的实例，把 pin 标记 failed。
   * 支持两种退避策略：
   *   linear      — base * (1 + N)
   *   exponential — base * 2^N（封顶 cooldownMaxMs）
   * per-template 覆盖：从 instances 里找该实例的模板配置，有 cooldownMs/quotaCooldownMs/cooldownStrategy 则覆盖全局。
   */
  fail(session: string | undefined, instanceId: string, status?: number, instances?: InstanceConfig[], templates?: Record<string, any>): void {
    const h = this.health.get(instanceId) ?? { cooldownUntil: 0, fails: 0 };
    h.fails++;
    const isQuota = Gateway.isQuotaError(status);
    // per-template 覆盖
    let base = isQuota ? this.quotaCooldownMs : this.cooldownMs;
    let strategy = this.cooldownStrategy;
    const inst = instances?.find(i => i.id === instanceId);
    if (inst && templates) {
      const tpl = templates[inst.template];
      if (tpl) {
        if (isQuota && tpl.quotaCooldownMs) base = tpl.quotaCooldownMs;
        else if (!isQuota && tpl.cooldownMs) base = tpl.cooldownMs;
        if (tpl.cooldownStrategy) strategy = tpl.cooldownStrategy;
      }
    }
    let cooldown: number;
    if (strategy === "fixed") {
      cooldown = base;
    } else if (strategy === "exponential") {
      cooldown = Math.min(base * Math.pow(2, h.fails), this.cooldownMaxMs);
    } else {
      cooldown = base * (1 + h.fails);
    }
    h.cooldownUntil = Date.now() + cooldown;
    this.health.set(instanceId, h);
    if (session && this.sticky.get(session)?.instanceId === instanceId) {
      const p = this.sticky.get(session)!;
      this.sticky.set(session, { instanceId: p.instanceId, pinnedAt: p.pinnedAt, failed: true });
    }
  }

  /** 成功 → 实例恢复；失败惩罚衰减（每次成功减 1，不硬清零），保留一段较低权重 = 失败过的实例短暂降权 */
  ok(instanceId: string): void {
    const h = this.health.get(instanceId);
    if (!h) return;
    h.fails = Math.max(0, h.fails - 1);
    h.cooldownUntil = 0;
    this.health.set(instanceId, h);
  }

  /** 从账号池按策略选一个 key（轮询）。空池返回 undefined（= Bearer public） */
  pickKey(instanceId: string, keys: string[] | undefined): string | undefined {
    if (!keys || keys.length === 0) return undefined;
    const st = this.keyIdx.get(instanceId) ?? 0;
    const k = keys[st % keys.length];
    this.keyIdx.set(instanceId, st + 1);
    return k;
  }

  /** 从代理池按策略选一个 proxy（轮询/随机）。空池返回 undefined（= 直连） */
  pickProxy(instanceId: string, proxies: string[] | undefined, strategy: "round-robin" | "random" = "round-robin"): string | undefined {
    if (!proxies || proxies.length === 0) return undefined;
    if (strategy === "random") return proxies[Math.floor(Math.random() * proxies.length)];
    const st = this.proxyIdx.get(instanceId) ?? 0;
    const p = proxies[st % proxies.length];
    this.proxyIdx.set(instanceId, st + 1);
    return p;
  }

  /** 查看状态（面板用） */
  status(): { sticky: Record<string, string>; health: Record<string, { cooldownLeftMs: number; fails: number }> } {
    const now = Date.now();
    const h: Record<string, { cooldownLeftMs: number; fails: number }> = {};
    for (const [id, s] of this.health) {
      h[id] = { cooldownLeftMs: Math.max(0, s.cooldownUntil - now), fails: s.fails };
    }
    const sticky: Record<string, string> = {};
    for (const [k, v] of this.sticky) sticky[k] = v.instanceId;
    return { sticky, health: h };
  }

  reset(): void {
    this.sticky.clear(); this.health.clear(); this.rrIndex = 0;
    this.keyIdx.clear(); this.proxyIdx.clear();
  }
}
