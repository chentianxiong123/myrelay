/**
 * 网关选路层 —— 只管三件事（网关自身，不碰模型管理）：
 *   1. 会话 (session)：请求的身份 key
 *   2. 黏性 (sticky)：session → 实例 的绑定（让同一会话固定用一个实例，保 cache 亲和）
 *   3. 健康 (health)：实例级失败冷却；黏性绑到坏实例时会解绑重选
 *
 * 实例来自同一模板的多个实现（如 opencodezen 的匿名直连 / ipv4 / ipv6）。
 */
import type { InstanceConfig } from "./config.ts";

export type Strategy = "round-robin" | "sticky" | "random";

interface HealthState {
  /** 冷却到期时间戳；0 = 健康 */
  cooldownUntil: number;
  fails: number;
}

export class Gateway {
  private sticky = new Map<string, string>();   // session → instance id
  private health = new Map<string, HealthState>(); // instance id → 健康
  private rrIndex = 0;

  constructor(
    public strategy: Strategy = "sticky",
    public cooldownMs: number = 30000,
  ) {}

  /** 当前健康（未冷却）的实例 */
  healthy(instances: InstanceConfig[]): InstanceConfig[] {
    const now = Date.now();
    const out = instances.filter(i => {
      if (i.enabled === false) return false;
      const h = this.health.get(i.id);
      return !h || h.cooldownUntil <= now;
    });
    // 全部冷却时，放行全部（避免全挂）—— 这是网关兜底，不是模型健康管理
    return out.length ? out : instances.filter(i => i.enabled !== false);
  }

  /**
   * 为一个会话挑实例：
   *   sticky：已绑定且健康 → 沿用；否则从健康实例里选一个并绑定
   *   round-robin / random：每次按策略选，不记黏性
   */
  select(session: string, instances: InstanceConfig[]): InstanceConfig | null {
    const pool = this.healthy(instances);
    if (pool.length === 0) return null;
    let chosen: InstanceConfig;
    if (this.strategy === "sticky") {
      const boundId = this.sticky.get(session);
      const bound = boundId ? pool.find(i => i.id === boundId) : undefined;
      chosen = bound ?? pool[Math.floor(Math.random() * pool.length)];
      this.sticky.set(session, chosen.id);
    } else if (this.strategy === "random") {
      chosen = pool[Math.floor(Math.random() * pool.length)];
    } else {
      chosen = pool[this.rrIndex % pool.length];
      this.rrIndex++;
    }
    return chosen;
  }

  /** 实例失败 → 冷却；若是当前会话黏性绑定的实例，解绑让它下次重选 */
  fail(session: string | undefined, instanceId: string): void {
    const h = this.health.get(instanceId) ?? { cooldownUntil: 0, fails: 0 };
    h.fails++;
    h.cooldownUntil = Date.now() + this.cooldownMs;
    this.health.set(instanceId, h);
    if (session && this.sticky.get(session) === instanceId) this.sticky.delete(session);
  }

  /** 成功 → 清冷却（实例恢复） */
  ok(instanceId: string): void {
    this.health.delete(instanceId);
  }

  /** 查看状态（面板用） */
  status(): { sticky: Record<string, string>; health: Record<string, { cooldownLeftMs: number; fails: number }> } {
    const now = Date.now();
    const h: Record<string, { cooldownLeftMs: number; fails: number }> = {};
    for (const [id, s] of this.health) {
      h[id] = { cooldownLeftMs: Math.max(0, s.cooldownUntil - now), fails: s.fails };
    }
    return { sticky: Object.fromEntries(this.sticky), health: h };
  }

  reset(): void {
    this.sticky.clear(); this.health.clear(); this.rrIndex = 0;
  }
}
