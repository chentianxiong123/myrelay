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
import { normalizeForMatch, type CooldownRule, type ExitConfig, type InstanceConfig, type ProxyPoolConfig, type StickyConfig } from "./config.ts";

export type Strategy = "round-robin" | "sticky";

interface HealthState {
  /** 冷却到期时间戳；0 = 健康 */
  cooldownUntil: number;
  fails: number;
  /** 被规则链永久隔离（action=ban）；只能人工解除 */
  banned?: boolean;
  /** 命中隔离的规则名（面板展示用） */
  banRule?: string;
  lastStatus?: number;
  lastTestAt?: number;
  lastOkAt?: number;
  retryAfterMs?: number;
}

/** 出口/实例×出口健康（冷却 + 最近观测统计；配额表直接读它） */
type ExitHealth = {
  cooldownUntil: number;
  fails: number;
  lastStatus?: number;
  lastTestAt?: number;
  lastOkAt?: number;
  retryAfterMs?: number;
};

/** 额度观测统计（运行期内存：只给额度表/规则引擎看，不参与冷却判断） */
export type QuotaStat = {
  lastStatus?: number;
  lastTestAt?: number;
  lastOkAt?: number;
  retryAfterMs?: number;
};

/** 黏性 pin（学 cpa PinEntry）：会话 → 实例 + 打 pin 时间戳；failed=true 表示 pin 的实例刚故障，待迁移 */
export interface StickyEntry {
  instanceId: string;
  pinnedAt: number;
  failed?: boolean;
}

export class Gateway {
  private sticky = new Map<string, StickyEntry>();   // session → {instanceId, pinnedAt}
  private health = new Map<string, HealthState>(); // instance id → 健康
  private exitHealth = new Map<string, ExitHealth>(); // 出口名 → 连接层健康
  private pairHealth = new Map<string, ExitHealth>(); // `${instanceId}\0${exitName}` → 额度/可用性
  private quotaStats = new Map<string, QuotaStat>();  // `${instanceId}\0${exitName}` → 最近观测统计
  private rrIndex = 0;
  private poolIdx = new Map<string, number>();   // pool + instance → 轮询位置
  private keyIdx = new Map<string, number>();    // instance id → 账号池轮询位置
  private proxyIdx = new Map<string, number>();  // instance id → 代理池轮询位置
  private stickyCfg: StickyConfig;
  /**
   * sticky 每次被改动就 +1。落盘用：定时器比对版本号，没变就不写盘 ——
   * 每个请求都会刷新 pinnedAt，按请求写盘会把磁盘写爆。
   */
  private stickyRev = 0;

  /** 出口连通失败后的冷却（默认 24h）：失败的出口直接踢出池，直到手动重测通过 */
  public exitCooldownMs: number = 86400000;

  constructor(
    public strategy: Strategy = "sticky",
    public cooldownMs: number = 30000,
    sticky?: Partial<StickyConfig>,
    seedSticky?: Map<string, StickyEntry>,
    public quotaCooldownMs: number = 3600000,
    public cooldownStrategy: "fixed" | "linear" | "exponential" = "linear",
    public cooldownMaxMs: number = 1800000,
    public cooldownRules: CooldownRule[] = [],
    /** 命中永久隔离时回调（instanceId, 规则名）—— 由外部持久化到 config.json */
    private onBan?: (instanceId: string, ruleName: string) => void,
    /** 进入冷却时回调（instanceId, 规则名, 冷却毫秒）—— 由外部写系统日志 */
    private onCooldown?: (instanceId: string, ruleName: string, cooldownMs: number) => void,
    /** 启动时恢复上次落盘的 health（冷却/失败数/隔离），重启不再「一键复活」 */
    seedHealth?: Record<string, { cooldownUntil: number; fails: number; banned?: boolean; banRule?: string }>,
    /** 启动时恢复出口健康 + 实例×出口健康 */
    seedPool?: { exitHealth?: Record<string, ExitHealth>; pairHealth?: Record<string, ExitHealth>; quotaStats?: Record<string, QuotaStat> },
  ) {
    this.stickyCfg = {
      persist: sticky?.persist === true,
      ttlSeconds: sticky?.ttlSeconds ?? 86400,
      maxEntries: sticky?.maxEntries ?? 10000,
      requireSession: sticky?.requireSession !== false,
    };
    // 热重载时把旧网关的会话绑定搬过来，避免 reload 后会话重选（身份漂移被风控盯）
    if (seedSticky && seedSticky.size) this.sticky = new Map(seedSticky);
    if (seedHealth) this.restore(seedHealth);
    if (seedPool?.exitHealth) this.restoreExitSnapshot(seedPool.exitHealth);
    if (seedPool?.pairHealth) this.restorePairSnapshot(seedPool.pairHealth);
    if (seedPool?.quotaStats) this.restoreQuotaStats(seedPool.quotaStats);
  }

  /** 状态变化回调（server 注入：debounce 落盘用） */
  onChange?: () => void;

  /** 导出 health 快照（落盘用）：只留非空条目 */
  snapshot(): Record<string, { cooldownUntil: number; fails: number; banned?: boolean; banRule?: string }> {
    const now = Date.now();
    const out: Record<string, { cooldownUntil: number; fails: number; banned?: boolean; banRule?: string }> = {};
    for (const [id, h] of this.health) {
      const cooldownUntil = h.cooldownUntil > now ? h.cooldownUntil : 0;
      if (!cooldownUntil && !h.fails && !h.banned) continue;
      out[id] = { cooldownUntil, fails: h.fails };
      if (h.banned) { out[id].banned = true; if (h.banRule) out[id].banRule = h.banRule; }
    }
    return out;
  }

  /** 恢复 health 快照（过期的冷却自动丢弃） */
  restore(snapshot: Record<string, { cooldownUntil: number; fails: number; banned?: boolean; banRule?: string }>): void {
    const now = Date.now();
    for (const [id, h] of Object.entries(snapshot ?? {})) {
      if (!h || typeof h !== "object") continue;
      const cooldownUntil = Number(h.cooldownUntil) > now ? Number(h.cooldownUntil) : 0;
      const fails = Number(h.fails) > 0 ? Math.floor(Number(h.fails)) : 0;
      if (!cooldownUntil && !fails && h.banned !== true) continue;
      this.health.set(id, { cooldownUntil, fails, ...(h.banned === true ? { banned: true, banRule: h.banRule } : {}) });
    }
  }

  /** 导出出口健康快照（只留非空条目） */
  snapshotExits(): Record<string, ExitHealth> {
    const now = Date.now();
    const out: Record<string, ExitHealth> = {};
    for (const [id, h] of this.exitHealth) {
      const cooldownUntil = h.cooldownUntil > now ? h.cooldownUntil : 0;
      if (!cooldownUntil && !h.fails) continue;
      out[id] = { cooldownUntil, fails: h.fails };
    }
    return out;
  }

  /** 导出实例×出口健康快照（含最近观测统计，热重载时在内存里保留） */
  snapshotPairs(): Record<string, ExitHealth> {
    const now = Date.now();
    const out: Record<string, ExitHealth> = {};
    for (const [id, h] of this.pairHealth) {
      const cooldownUntil = h.cooldownUntil > now ? h.cooldownUntil : 0;
      if (!cooldownUntil && !h.fails && h.lastTestAt === undefined) continue;
      out[id] = { ...h, cooldownUntil };
    }
    return out;
  }

  private restoreExitMap(target: Map<string, ExitHealth>, snapshot?: Record<string, ExitHealth>): void {
    const now = Date.now();
    for (const [id, h] of Object.entries(snapshot ?? {})) {
      if (!h || typeof h !== "object") continue;
      const cooldownUntil = Number(h.cooldownUntil) > now ? Number(h.cooldownUntil) : 0;
      const fails = Number(h.fails) > 0 ? Math.floor(Number(h.fails)) : 0;
      const hasStats = h.lastTestAt !== undefined || h.lastStatus !== undefined;
      if (!cooldownUntil && !fails && !hasStats) continue;
      const entry: ExitHealth = { cooldownUntil, fails };
      if (h.lastStatus !== undefined) entry.lastStatus = h.lastStatus;
      if (h.lastTestAt !== undefined) entry.lastTestAt = h.lastTestAt;
      if (h.lastOkAt !== undefined) entry.lastOkAt = h.lastOkAt;
      if (h.retryAfterMs !== undefined) entry.retryAfterMs = h.retryAfterMs;
      target.set(id, entry);
    }
  }

  restoreExitSnapshot(snapshot?: Record<string, ExitHealth>): void {
    this.restoreExitMap(this.exitHealth, snapshot);
  }

  restorePairSnapshot(snapshot?: Record<string, ExitHealth>): void {
    this.restoreExitMap(this.pairHealth, snapshot);
  }

  /** 导出额度观测统计（热重载时保留在内存） */
  snapshotQuotaStats(): Record<string, QuotaStat> {
    return Object.fromEntries(this.quotaStats.entries());
  }

  private restoreQuotaStats(snapshot?: Record<string, QuotaStat>): void {
    for (const [k, v] of Object.entries(snapshot ?? {})) {
      if (!v || typeof v !== "object") continue;
      this.quotaStats.set(k, { ...v });
    }
  }

  /** 某出口当前是否可用（未被连通性冷却） */
  exitHealthy(exitName: string): boolean {
    const h = this.exitHealth.get(exitName);
    return !h || h.cooldownUntil <= Date.now();
  }

  /** (实例, 出口) 是否可用（未被额度冷却、且出口连通性正常） */
  pairHealthy(instanceId: string, exitName: string): boolean {
    if (!this.exitHealthy(exitName)) return false;
    const h = this.pairHealth.get(`${instanceId}\u0000${exitName}`);
    return !h || h.cooldownUntil <= Date.now();
  }

  exitOk(exitName: string): void {
    const h = this.exitHealth.get(exitName);
    if (!h) return;
    const had = h.fails > 0 || h.cooldownUntil > 0;
    h.fails = 0;
    h.cooldownUntil = 0;
    this.exitHealth.set(exitName, h);
    if (had) this.onChange?.();
  }

  /** 出口连通层失败：直接踢出（长冷却 exitCooldownMs，默认 24h），不再 60 秒后反复重试 */
  exitFail(exitName: string): void {
    const h = this.exitHealth.get(exitName) ?? { cooldownUntil: 0, fails: 0 };
    h.fails++;
    h.cooldownUntil = Date.now() + this.exitCooldownMs;
    this.exitHealth.set(exitName, h);
    this.onCooldown?.(exitName, "出口连通失败（踢出）", h.cooldownUntil - Date.now());
    this.onChange?.();
  }

  pairOk(instanceId: string, exitName: string, status = 200): void {
    const key = `${instanceId}\u0000${exitName}`;
    const now = Date.now();
    const qs = this.quotaStats.get(key) ?? {};
    qs.lastStatus = status;
    qs.lastTestAt = now;
    qs.lastOkAt = now;
    qs.retryAfterMs = undefined;
    this.quotaStats.set(key, qs);
    const h = this.pairHealth.get(key);
    if (!h) return;
    const had = h.fails > 0 || h.cooldownUntil > 0;
    h.fails = 0;
    h.cooldownUntil = 0;
    this.pairHealth.set(key, h);
    if (had) this.onChange?.();
  }

  /**
   * 实例×出口失败：按现有 cooldownRules 计算时长，冷却落在复合键上。
   * 命中 action=ban → 升级为实例级隔离（如无效密钥）。
   * @returns 是否升级到实例级（true = 调用方/此处已做实例 ban）
   */
  pairFail(
    instanceId: string,
    exitName: string,
    status?: number,
    instances?: InstanceConfig[],
    templates?: Record<string, any>,
    errorText?: string,
    session?: string,
    retryAfterMs?: number,
  ): boolean {
    const key = `${instanceId}\u0000${exitName}`;
    const now = Date.now();
    const h = this.pairHealth.get(key) ?? { cooldownUntil: 0, fails: 0 };
    h.fails++;
    const qs = this.quotaStats.get(key) ?? {};
    qs.lastStatus = status;
    qs.lastTestAt = now;
    const ra = Number(retryAfterMs);
    qs.retryAfterMs = Number.isFinite(ra) && ra > 0 ? Math.floor(ra) : undefined;
    this.quotaStats.set(key, qs);
    const out = this.failureOutcome(instanceId, h.fails, status, instances, templates, errorText, retryAfterMs);
    if (out.ban) {
      this.pairHealth.set(key, h);
      this.markPinFailed(session, instanceId);
      this.banInstance(instanceId, out.ruleName);
      return true;
    }
    h.cooldownUntil = now + out.cooldownMs;
    this.pairHealth.set(key, h);
    this.onCooldown?.(`${instanceId}@${exitName}`, out.ruleName, out.cooldownMs);
    this.onChange?.();
    return false;
  }

  /**
   * 为绑池实例挑一个可用出口名：
   *   过滤 = 出口存在/启用 + 出口连通性健康 + (实例,出口)额度健康
   *   策略 = 池 strategy（random 默认 / round-robin）
   */
  pickPoolExit(
    instanceId: string,
    poolName: string,
    pool: ProxyPoolConfig,
    exits: Record<string, ExitConfig>,
    exclude?: Set<string>,
  ): string | undefined {
    const candidates = this.poolCandidates(instanceId, pool, exits, exclude);
    if (candidates.length === 0) return undefined;
    if (pool.strategy === "round-robin") {
      const key = `${instanceId}\u0000${poolName}`;
      const idx = this.poolIdx.get(key) ?? 0;
      this.poolIdx.set(key, idx + 1);
      return candidates[idx % candidates.length];
    }
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  /** 池内对该实例当前可用的出口名列表 */
  poolCandidates(
    instanceId: string,
    pool: ProxyPoolConfig,
    exits: Record<string, ExitConfig>,
    exclude?: Set<string>,
  ): string[] {
    if (pool.isActive === false) return [];
    const out: string[] = [];
    for (const name of pool.exits ?? []) {
      if (exclude?.has(name)) continue;
      const ex = exits[name];
      if (!ex || ex.isActive === false) continue;
      if (!this.pairHealthy(instanceId, name)) continue;
      out.push(name);
    }
    return out;
  }

  /**
   * 无黏性选路：只做加权轮询，**不读也不写 sticky**。
   *
   * 给内部通道（/internal/*）用：测试/探活请求不该污染真实会话的 pin，
   * 也不该因为测试失败就把别人的会话标记 failed。
   */
  selectRoundRobin(instances: InstanceConfig[]): InstanceConfig | null {
    const pool = this.healthy(instances);
    if (pool.length === 0) return null;
    return this.pickWeighted(pool);
  }

  /** 导出 sticky 快照（供热重载保留会话绑定 / 落盘） */
  get stickyMap(): Map<string, StickyEntry> { return this.sticky; }

  /** sticky 版本号：每次改动 +1。落盘方据此判断要不要写。 */
  get stickyVersion(): number { return this.stickyRev; }

  /** pin 是否已过期：距上次命中超过 ttlSeconds（空闲超时，不是绝对寿命） */
  private expired(entry: StickyEntry | undefined, now: number): boolean {
    return !!entry && now - entry.pinnedAt > this.stickyCfg.ttlSeconds * 1000;
  }

  /**
   * 当前健康（未冷却）的实例。被永久隔离的实例不参与路由。
   *
   * 全部冷却时**返回空**，不做「放行全部」的兜底 —— 放行只会把请求打到必然失败的
   * 实例上，把「本地无可用实例」这个事实藏进上游的 429 里。上层据此直接回 503。
   */
  healthy(instances: InstanceConfig[]): InstanceConfig[] {
    const now = Date.now();
    return instances.filter(i => {
      if (i.enabled !== true) return false;
      // 隔离状态两处都有：实例配置（持久化，重启仍在）+ 内存 health（本次运行命中）
      if (i.banned) return false;
      const h = this.health.get(i.id);
      if (h?.banned) return false;
      return !h || h.cooldownUntil <= now;
    });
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

  /** 打 pin：容量满则先清过期、再淘汰最旧（按 pinnedAt），最后写入并刷新时间戳 */
  private pin(session: string, instanceId: string): void {
    const now = Date.now();
    if (!this.sticky.has(session) && this.sticky.size >= this.stickyCfg.maxEntries) {
      // 先回收已过期的：过期条目本来就不该继续占额度
      for (const [k, v] of this.sticky) {
        if (this.expired(v, now)) this.sticky.delete(k);
      }
      // 仍然满 → 淘汰最旧的
      if (this.sticky.size >= this.stickyCfg.maxEntries) {
        let oldestKey: string | undefined;
        let oldestAt = Infinity;
        for (const [k, v] of this.sticky) {
          if (v.pinnedAt < oldestAt) { oldestAt = v.pinnedAt; oldestKey = k; }
        }
        if (oldestKey !== undefined) this.sticky.delete(oldestKey);
      }
    }
    this.sticky.set(session, { instanceId, pinnedAt: now });
    this.stickyRev++;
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
      const now = Date.now();
      // 黏性：pin 未失败、未过期、实例仍健康 → 沿用并续期（pinnedAt 刷新 = 空闲计时重置）
      const inst =
        bound && !bound.failed && !this.expired(bound, now)
          ? pool.find(i => i.id === bound.instanceId)
          : undefined;
      if (inst) {
        this.sticky.set(session, { instanceId: inst.id, pinnedAt: now });
        this.stickyRev++;
        chosen = inst;
      } else {
        // 无 pin / 已过期 / 故障待迁移（bound.failed，或 pin 实例已不在健康池）
        // → 加权轮询下一个（失败越多越少抽中）+ 打 pin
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
   *
   * 决策顺序：
   *   1. 规则链（cooldownRules）：按数组顺序，首个命中的规则决定动作
   *      —— action=ban → 永久隔离；否则用规则的 cooldownMs / strategy
   *   2. 无规则命中 → 默认退避：配额类错误(429/402/403)用 quotaCooldownMs，其余用 cooldownMs
   *      fixed = base | linear = base*(1+N) | exponential = base*2^N（封顶 cooldownMaxMs）
   * per-template 覆盖：模板有 cooldownMs/quotaCooldownMs/cooldownStrategy 时覆盖全局。
   *
   * @param errorText 上游错误文本（用于关键词匹配）；为空则只按状态码/次数匹配
   */
  fail(
    session: string | undefined,
    instanceId: string,
    status?: number,
    instances?: InstanceConfig[],
    templates?: Record<string, any>,
    errorText?: string,
    retryAfterMs?: number,
  ): void {
    const now = Date.now();
    const h = this.health.get(instanceId) ?? { cooldownUntil: 0, fails: 0 };
    h.fails++;
    h.lastStatus = status;
    h.lastTestAt = now;
    const ra = Number(retryAfterMs);
    if (Number.isFinite(ra) && ra > 0) h.retryAfterMs = Math.floor(ra);
    else h.retryAfterMs = undefined;
    const out = this.failureOutcome(instanceId, h.fails, status, instances, templates, errorText, retryAfterMs);
    if (out.ban) {
      this.health.set(instanceId, h);
      this.markPinFailed(session, instanceId);
      this.banInstance(instanceId, out.ruleName);
      return;
    }
    h.cooldownUntil = now + out.cooldownMs;
    this.health.set(instanceId, h);
    this.markPinFailed(session, instanceId);
    // 冷却事件进系统日志（规则链命中 / 默认退避），否则面板系统日志里看不到
    this.onCooldown?.(instanceId, out.ruleName, out.cooldownMs);
    this.onChange?.();
  }

  /** 公共失败分级：per-template 覆盖 → 规则链（ban / cooldownMs / strategy）→ 默认退避 */
  private failureOutcome(
    instanceId: string,
    fails: number,
    status?: number,
    instances?: InstanceConfig[],
    templates?: Record<string, any>,
    errorText?: string,
    retryAfterMs?: number,
  ): { ban: boolean; ruleName: string; cooldownMs: number } {
    const isQuota = Gateway.isQuotaError(status);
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
    const rule = this.matchRule(status, errorText, fails, inst?.template);
    if (rule) {
      if (rule.action === "ban") {
        return { ban: true, ruleName: rule.name ?? "ban", cooldownMs: Number.MAX_SAFE_INTEGER };
      }
      if (rule.cooldownMs !== undefined) base = rule.cooldownMs;
      if (rule.strategy) strategy = rule.strategy;
    }
    let cooldown: number;
    const ra = Number(retryAfterMs);
    if (Number.isFinite(ra) && ra > 0) {
      // 上游给了真实 retry-after（秒/日期已转 ms）→ 以它为准，别再拍 24h
      cooldown = Math.max(1000, Math.min(Math.floor(ra), 7 * 24 * 3600 * 1000));
    } else if (strategy === "fixed") cooldown = base;
    else if (strategy === "exponential") cooldown = Math.min(base * Math.pow(2, fails), this.cooldownMaxMs);
    else cooldown = base * (1 + fails);
    return { ban: false, ruleName: rule?.name ?? "默认退避", cooldownMs: cooldown };
  }

  /** 实例级永久隔离（规则 action=ban 命中时共用） */
  private banInstance(instanceId: string, ruleName: string | undefined): void {
    const h = this.health.get(instanceId) ?? { cooldownUntil: 0, fails: 0 };
    h.banned = true;
    h.banRule = ruleName ?? "ban";
    h.cooldownUntil = Number.MAX_SAFE_INTEGER;
    this.health.set(instanceId, h);
    this.onBan?.(instanceId, h.banRule);
    this.onChange?.();
  }

  /** 规则链匹配：按顺序找第一条命中的规则。条件之间为「与」关系。 */
  private matchRule(
    status: number | undefined,
    errorText: string | undefined,
    fails: number,
    templateName?: string,
  ): CooldownRule | undefined {
    if (!this.cooldownRules.length) return undefined;
    const text = normalizeForMatch(errorText ?? "");
    for (const rule of this.cooldownRules) {
      // 模板限定：规则只对这些模板生效（不设 = 所有模板）
      if (rule.templates?.length && (!templateName || !rule.templates.includes(templateName))) continue;
      if (rule.status?.length && (status === undefined || !rule.status.includes(status))) continue;
      // 两边都归一化：规则可能没经过 config 装载（测试里直接构造），分隔符写法要等价
      if (rule.keywords?.length && !rule.keywords.some(k => text.includes(normalizeForMatch(k)))) continue;
      if (rule.minFails !== undefined && fails < rule.minFails) continue;
      return rule;
    }
    return undefined;
  }

  /** 会话黏性绑定的实例失败 → 把 pin 标记 failed，触发重选 */
  private markPinFailed(session: string | undefined, instanceId: string): void {
    if (!session) return;
    const p = this.sticky.get(session);
    if (p?.instanceId !== instanceId) return;
    this.sticky.set(session, { instanceId: p.instanceId, pinnedAt: p.pinnedAt, failed: true });
    this.stickyRev++;
  }

  /** 人工解除某个实例的永久隔离（面板「解除隔离」用） */
  unban(instanceId: string): void {
    const h = this.health.get(instanceId);
    if (!h) return;
    h.banned = false;
    h.banRule = undefined;
    h.fails = 0;
    h.cooldownUntil = 0;
    this.health.set(instanceId, h);
    this.onChange?.();
  }

  /** 成功 → 实例恢复；失败惩罚衰减（每次成功减 1，不硬清零），保留一段较低权重 = 失败过的实例短暂降权 */
  ok(instanceId: string): void {
    const h = this.health.get(instanceId);
    if (!h) return;
    const now = Date.now();
    const had = h.fails > 0 || h.cooldownUntil > 0;
    h.fails = Math.max(0, h.fails - 1);
    h.cooldownUntil = 0;
    h.retryAfterMs = undefined;
    h.lastStatus = 200;
    h.lastTestAt = now;
    h.lastOkAt = now;
    this.health.set(instanceId, h);
    if (had) this.onChange?.();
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
  status(): {
    sticky: Record<string, string>;
    health: Record<string, { cooldownLeftMs: number; fails: number; banned?: boolean; banRule?: string; cooldownUntil?: number; lastStatus?: number; lastTestAt?: number; lastOkAt?: number; retryAfterMs?: number }>;
    exitHealth: Record<string, { cooldownLeftMs: number; fails: number; cooldownUntil?: number }>;
    pairHealth: Record<string, { cooldownLeftMs: number; fails: number; cooldownUntil?: number; lastStatus?: number; lastTestAt?: number; lastOkAt?: number; retryAfterMs?: number }>;
    quotaStats: Record<string, QuotaStat>;
  } {
    const now = Date.now();
    const h: Record<string, { cooldownLeftMs: number; fails: number; banned?: boolean; banRule?: string; cooldownUntil?: number; lastStatus?: number; lastTestAt?: number; lastOkAt?: number; retryAfterMs?: number }> = {};
    for (const [id, s] of this.health) {
      h[id] = { cooldownLeftMs: Math.max(0, s.cooldownUntil - now), fails: s.fails, cooldownUntil: s.cooldownUntil > now ? s.cooldownUntil : 0 };
      if (s.banned) {
        h[id].banned = true;
        if (s.banRule) h[id].banRule = s.banRule;
      }
      if (s.lastStatus !== undefined) h[id].lastStatus = s.lastStatus;
      if (s.lastTestAt !== undefined) h[id].lastTestAt = s.lastTestAt;
      if (s.lastOkAt !== undefined) h[id].lastOkAt = s.lastOkAt;
      if (s.retryAfterMs !== undefined) h[id].retryAfterMs = s.retryAfterMs;
    }
    const eh: Record<string, { cooldownLeftMs: number; fails: number; cooldownUntil?: number }> = {};
    for (const [id, s] of this.exitHealth) eh[id] = { cooldownLeftMs: Math.max(0, s.cooldownUntil - now), fails: s.fails, cooldownUntil: s.cooldownUntil > now ? s.cooldownUntil : 0 };
    const ph: Record<string, { cooldownLeftMs: number; fails: number; cooldownUntil?: number; lastStatus?: number; lastTestAt?: number; lastOkAt?: number; retryAfterMs?: number }> = {};
    for (const [id, s] of this.pairHealth) {
      ph[id] = { cooldownLeftMs: Math.max(0, s.cooldownUntil - now), fails: s.fails, cooldownUntil: s.cooldownUntil > now ? s.cooldownUntil : 0 };
      if (s.lastStatus !== undefined) ph[id].lastStatus = s.lastStatus;
      if (s.lastTestAt !== undefined) ph[id].lastTestAt = s.lastTestAt;
      if (s.lastOkAt !== undefined) ph[id].lastOkAt = s.lastOkAt;
      if (s.retryAfterMs !== undefined) ph[id].retryAfterMs = s.retryAfterMs;
    }
    const sticky: Record<string, string> = {};
    for (const [k, v] of this.sticky) sticky[k] = v.instanceId;
    const quotaStats: Record<string, QuotaStat> = {};
    for (const [k, v] of this.quotaStats) quotaStats[k] = { ...v };
    return { sticky, health: h, exitHealth: eh, pairHealth: ph, quotaStats };
  }

  reset(): void {
    this.sticky.clear(); this.health.clear(); this.exitHealth.clear(); this.pairHealth.clear(); this.quotaStats.clear(); this.rrIndex = 0;
    this.keyIdx.clear(); this.proxyIdx.clear(); this.poolIdx.clear();
  }
}
