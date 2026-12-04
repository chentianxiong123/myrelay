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
      chosen = pool[this.rrIndex % pool.length];
      this.rrIndex++;
    } else {
      const now = Date.now();
      const bound = this.sticky.get(session);
      // failed=true → pin 的实例已故障（待迁移），不算有效 pin
      const valid = bound && !bound.failed && now - bound.pinnedAt < this.stickyCfg.ttlSeconds * 1000;
      const inst = valid ? pool.find(i => i.id === bound.instanceId) : undefined;
      if (inst && bound) {
        // 命中：沿用并续期（清 failed）
        this.sticky.set(session, { instanceId: inst.id, pinnedAt: now });
        chosen = inst;
      } else {
        // pin 无效：故障迁移（bound.failed）→ 确定性迁 keyed；新会话 → 确定性轮询
        chosen = bound?.failed ? this.pickKeyed(pool) : pool[this.rrIndex++ % pool.length];
        this.pin(session, chosen.id);
      }
    }
    return chosen;
  }

  /**
   * 故障迁移时的确定性重选（不随机撞）：
   *   优先「keyed」实例（apiKey/apiKeys 非空 = 真实配额，如 opencodezen 的 oz-key）——确定性取第一个；
   *   无 keyed → 按轮询顺序取（确定性）。
   * 额度耗尽的出口已被健康池排除，这里只会挑到还活着的出口；会话随后黏住它（pin 刷新），不再回去试死出口。
   */
  private pickKeyed(pool: InstanceConfig[]): InstanceConfig {
    const keyed = pool.filter(i => i.apiKey || (i.apiKeys && i.apiKeys.length > 0));
    if (keyed.length) return keyed[0];
    return pool[this.rrIndex++ % pool.length];
  }

  /** 配额/限流错误（429/402/403）：额度耗尽或限流，隔离更久，避免反复打到没额的出口 */
  static isQuotaError(status?: number): boolean {
    return status === 429 || status === 402 || status === 403;
  }

  /** 实例失败 → 冷却；若它是当前会话黏性绑定的实例，把 pin 标记 failed（下次 select 确定性迁移，不回去试死出口） */
  fail(session: string | undefined, instanceId: string, status?: number): void {
    const h = this.health.get(instanceId) ?? { cooldownUntil: 0, fails: 0 };
    h.fails++;
    // 配额/限流 → 长冷却（默认 1 小时=额度窗口，实例被移出轮换）；普通失败 → 短冷却（默认 30s）
    h.cooldownUntil = Date.now() + (Gateway.isQuotaError(status) ? this.quotaCooldownMs : this.cooldownMs);
    this.health.set(instanceId, h);
    if (session && this.sticky.get(session)?.instanceId === instanceId) {
      const p = this.sticky.get(session)!;
      this.sticky.set(session, { instanceId: p.instanceId, pinnedAt: p.pinnedAt, failed: true });
    }
  }

  /** 成功 → 清冷却（实例恢复） */
  ok(instanceId: string): void {
    this.health.delete(instanceId);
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
