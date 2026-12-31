/**
 * 轻量额度规则引擎：
 *   - 配置 quotaRules：按模板/实例指定池、模型、并发、是否自动间隔扫描；
 *   - 逐出口用内部测试链路（forceExit、silent、不写 requests.log）测真实额度；
 *   - 结果写进 Gateway 内存额度表（pairHealth + exitHealth）：
 *       200 → 恢复可路由；429 → 用上游 retry-after 作为真实额度恢复时间（兜底规则链）；
 *       传输失败 → 出口连通性踢出；
 *   - 之后选路（poolCandidates / pairHealthy）只看这份内存额度统计；冷却到期自动恢复候选。
 *   - 运行期状态不落盘，重启清零；不碰 mihomo 配置。
 */
import type { AppConfig, InstanceConfig, QuotaRule } from "./config.ts";
import type { Router } from "./router.ts";
import { pickTestModel, runChatTest, runWithConcurrency } from "./test-run.ts";

export interface QuotaScanExitResult {
  ok: boolean;
  status: number;
  elapsedMs: number;
  error: string;
  transport: boolean;
  retryAfterMs?: number;
}

export interface QuotaScanTargetResult {
  instanceId: string;
  pool: string;
  model: string;
  total: number;
  usable: number;
  skipped: string[];
  results: Record<string, QuotaScanExitResult>;
  error?: string;
}

export interface QuotaRuleRunResult {
  rule: string;
  startedAt: number;
  finishedAt: number;
  targets: QuotaScanTargetResult[];
}

export interface QuotaScanOptions {
  model?: string;
  prompt?: string;
  maxTokens?: number;
  concurrency?: number;
  useRetryAfter?: boolean;
  force?: boolean;
  onEvent?: (ev: Record<string, any>) => void | Promise<void>;
}

/** 对一个池 × 实例做逐出口额度扫描（手动 API 与规则引擎共用） */
export async function scanPoolForInstance(
  router: Router,
  cfg: AppConfig,
  instanceId: string,
  poolName: string,
  opts: QuotaScanOptions = {},
): Promise<QuotaScanTargetResult> {
  const pool = cfg.proxyPools?.[poolName];
  if (!pool) throw new Error("pool not found: " + poolName);
  const inst = cfg.instances.find(i => i.id === instanceId);
  if (!inst) throw new Error("instance not found: " + instanceId);
  const cfgTpl = cfg.templates?.[inst.template];
  const rtTpl = router.templates.get(inst.template);
  if (!cfgTpl || !rtTpl) throw new Error(`template not ready: ${inst.template}`);

  const exits = cfg.exits ?? {};
  const gw = router.gateway;
  const allNames = (pool.exits ?? []).filter(n => exits[n] && exits[n].isActive !== false);
  const force = opts.force === true;
  const skipped: string[] = [];
  const names = allNames.filter((n) => {
    if (!gw.exitHealthy(n)) { skipped.push(n); return false; }
    if (!force && !gw.pairHealthy(inst.id, n)) { skipped.push(n); return false; }
    return true;
  });

  const model = pickTestModel(cfgTpl, inst, opts.model);
  const prompt = String(opts.prompt ?? "").trim()
    || (cfg.testPrompt?.trim() ? cfg.testPrompt : "请只回复：OK");
  const maxTokens = Math.max(1, Math.min(1024, Math.floor(Number(opts.maxTokens) || 16)));
  const concurrency = Math.max(1, Math.min(6, Math.floor(Number(opts.concurrency) || 2)));
  const allowRetryAfter = opts.useRetryAfter !== false;

  const results: Record<string, QuotaScanExitResult> = {};
  await opts.onEvent?.({ type: "start", pool: poolName, instanceId, model, total: names.length, skipped });

  await runWithConcurrency(names, concurrency, async (exitName) => {
    const testInst = { ...inst, proxyPool: poolName } as any;
    let r: any;
    try {
      r = await runChatTest(router, rtTpl, testInst, model, prompt, maxTokens, { forceExit: exitName });
    } catch (e) {
      r = { ok: false, status: 0, elapsedMs: 0, error: String(e).slice(0, 200), transport: true, retryAfterMs: undefined };
    }
    const retryAfterMs = allowRetryAfter ? r.retryAfterMs : undefined;
    if (r.ok) {
      gw.exitOk(exitName);
      gw.pairOk(inst.id, exitName, 200);
    } else if (r.transport === true || r.status === 0) {
      gw.exitFail(exitName);
    } else {
      gw.pairFail(inst.id, exitName, Number(r.status) || 0, cfg.instances, cfg.templates, r.error, undefined, retryAfterMs);
    }
    const item: QuotaScanExitResult = {
      ok: r.ok === true,
      status: Number(r.status) || 0,
      elapsedMs: Number(r.elapsedMs) || 0,
      error: String(r.error ?? ""),
      transport: r.transport === true,
      ...(r.retryAfterMs !== undefined ? { retryAfterMs: r.retryAfterMs } : {}),
    };
    results[exitName] = item;
    await opts.onEvent?.({ type: "result", name: exitName, ...item });
  });

  const usable = names.filter(n => results[n]?.ok).length;
  const out: QuotaScanTargetResult = { instanceId, pool: poolName, model, total: names.length, usable, skipped, results };
  await opts.onEvent?.({ type: "done", ...out });
  return out;
}

/** 规则 → 目标实例 + 池（instanceId 优先；否则匹配 template 下启用且绑池的实例） */
export function resolveQuotaTargets(cfg: AppConfig, rule: QuotaRule): Array<{ instance: InstanceConfig; poolName: string }> {
  const out: Array<{ instance: InstanceConfig; poolName: string }> = [];
  if (rule.instanceId) {
    const inst = cfg.instances.find(i => i.id === rule.instanceId);
    if (inst) {
      const poolName = rule.pool || inst.proxyPool;
      if (poolName && cfg.proxyPools?.[poolName]) out.push({ instance: inst, poolName });
    }
    return out;
  }
  if (rule.template) {
    for (const inst of cfg.instances) {
      if (inst.template !== rule.template || inst.enabled !== true) continue;
      const poolName = rule.pool || inst.proxyPool;
      if (poolName && cfg.proxyPools?.[poolName]) out.push({ instance: inst, poolName });
    }
  }
  return out;
}

export async function runQuotaRule(
  router: Router,
  cfg: AppConfig,
  rule: QuotaRule,
  onEvent?: (ev: Record<string, any>) => void | Promise<void>,
): Promise<QuotaRuleRunResult> {
  const startedAt = Date.now();
  const targets: QuotaScanTargetResult[] = [];
  for (const t of resolveQuotaTargets(cfg, rule)) {
    try {
      targets.push(await scanPoolForInstance(router, cfg, t.instance.id, t.poolName, {
        model: rule.model,
        prompt: rule.prompt,
        maxTokens: rule.maxTokens,
        concurrency: rule.concurrency,
        useRetryAfter: rule.useRetryAfter,
        force: rule.force,
        onEvent,
      }));
    } catch (e) {
      targets.push({
        instanceId: t.instance.id,
        pool: t.poolName,
        model: rule.model ?? "",
        total: 0, usable: 0, skipped: [], results: {},
        error: String((e as Error)?.message ?? e).slice(0, 300),
      });
    }
  }
  return { rule: rule.name ?? "", startedAt, finishedAt: Date.now(), targets };
}

/** 规则调度器：只有 enabled 且 intervalMs >= 60000 的规则才会起定时器（unref），默认手动 */
export function createQuotaRuleScheduler(deps: { cfg: () => AppConfig; router: () => Router }) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const nextAt = new Map<string, number>();
  const running = new Set<string>();
  const last = new Map<string, QuotaRuleRunResult>();
  const rulesOf = (): QuotaRule[] => (deps.cfg().quotaRules ?? []).filter(r => r.enabled !== false);
  const keyOf = (r: QuotaRule, i: number): string => r.name ?? `quota-rule-${i + 1}`;

  const clearTimers = (): void => {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    nextAt.clear();
  };

  const arm = (key: string, intervalMs: number): void => {
    const t = setTimeout(async () => {
      nextAt.delete(key);
      timers.delete(key);
      try { await runByName(key); } catch { /* 单次失败不杀调度器 */ }
      const rules = rulesOf();
      const idx = rules.findIndex((r, i) => keyOf(r, i) === key);
      if (idx >= 0) {
        const r = rules[idx];
        if (r.intervalMs && r.intervalMs >= 60000 && !running.has(key)) arm(key, r.intervalMs);
      }
    }, intervalMs);
    t.unref?.();
    timers.set(key, t);
    nextAt.set(key, Date.now() + intervalMs);
  };

  async function runByName(key: string): Promise<QuotaRuleRunResult> {
    const rules = rulesOf();
    const idx = rules.findIndex((r, i) => keyOf(r, i) === key || r.name === key);
    if (idx < 0) throw new Error("quota rule not found: " + key);
    if (running.has(key)) throw new Error("quota rule busy: " + key);
    running.add(key);
    try {
      const res = await runQuotaRule(deps.router(), deps.cfg(), rules[idx]);
      last.set(key, res);
      return res;
    } finally {
      running.delete(key);
    }
  }

  async function runNow(ruleName?: string): Promise<QuotaRuleRunResult[]> {
    const rules = rulesOf();
    if (ruleName) {
      const idx = rules.findIndex((r, i) => keyOf(r, i) === ruleName || r.name === ruleName);
      if (idx < 0) throw new Error("quota rule not found: " + ruleName);
      return [await runByName(keyOf(rules[idx], idx))];
    }
    const out: QuotaRuleRunResult[] = [];
    for (let i = 0; i < rules.length; i++) out.push(await runByName(keyOf(rules[i], i)));
    return out;
  }

  function status() {
    return (deps.cfg().quotaRules ?? []).map((r, i) => {
      const key = keyOf(r, i);
      return {
        ...r,
        key,
        running: running.has(key),
        lastRunAt: last.get(key)?.finishedAt ?? null,
        nextRunAt: nextAt.get(key) ?? null,
        last: last.get(key) ?? null,
      };
    });
  }

  return {
    start: (): void => reschedule(),
    stop: (): void => clearTimers(),
    reschedule,
    runNow,
    status,
  };

  function reschedule(): void {
    clearTimers();
    const rules = rulesOf();
    rules.forEach((r, i) => {
      const key = keyOf(r, i);
      if (r.intervalMs && r.intervalMs >= 60000 && !running.has(key)) arm(key, r.intervalMs);
    });
  }
}

export type QuotaRuleScheduler = ReturnType<typeof createQuotaRuleScheduler>;
