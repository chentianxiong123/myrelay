/**
 * 每日任务：按模板每天定时跑一次「测试示例」，失败的实例按**现有冷却规则链**处理
 * （gateway.fail → config.cooldownRules），于是坏实例被自动排除，到期自动回来。
 *
 * 设计约束：
 *   - 不新增任何状态：判定好坏、冷却多久全走已有机制；这里只是一个定时器 + 复用 test-run。
 *   - 按本机时区跑；同一模板一天只跑一次（跨重启不补跑，避免重启风暴）。
 *   - 与面板「一键测试示例」走完全相同的执行路径，避免两边判定漂移。
 */
import { normalizeDailyTest, type AppConfig, type ResolvedDailyTest } from "./config.ts";
import { logSystem } from "./monitor.ts";
import type { Router } from "./router.ts";
import { applyTestOutcomes, pickTestModel, runChatTest, runWithConcurrency } from "./test-run.ts";

export interface DailyTestSummary {
  at: string;
  template: string;
  total: number;
  ok: number;
  cooled: number;
  failed: string[];
}

/** 某一天（由 nowMs 决定）的调度时间点，epoch ms；按本机时区 */
export function scheduledAt(nowMs: number, hour: number, minute: number): number {
  const d = new Date(nowMs);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

/** 到点了吗：现在已过今天的调度点，且上次跑在调度点之前 */
export function isDue(nowMs: number, sched: { hour: number; minute: number }, lastRunAt: number): boolean {
  const at = scheduledAt(nowMs, sched.hour, sched.minute);
  return nowMs >= at && lastRunAt < at;
}

/**
 * 模板的生效调度：模板级覆盖 → 全局默认。
 * 全局 dailyTest.enabled 同时是总开关：关掉时任何模板都不调度（模板不能越过总开关单独打开）。
 */
export function effectiveSchedule(cfg: Pick<AppConfig, "dailyTest" | "templates">, template: string): ResolvedDailyTest {
  const base = cfg.dailyTest ?? DEFAULT_FALLBACK;
  const sched = normalizeDailyTest(cfg.templates?.[template]?.dailyTest, base);
  if (!base.enabled) return { ...sched, enabled: false };
  return sched;
}

const DEFAULT_FALLBACK: ResolvedDailyTest = { enabled: false, hour: 4, minute: 0, concurrency: 3 };

export interface DailyTestDeps {
  cfg: () => AppConfig;
  router: () => Router;
  /** 上次落盘的状态（重启后接着算「今天跑过没」） */
  seed?: Record<string, { lastRunAt: number; last?: DailyTestSummary | null }>;
  /** 日志出口（默认 logSystem），测试可注入 */
  log?: (event: string, detail: string) => void;
}

/** 跑一个模板的每日任务：测所有**启用**的实例，失败喂给冷却引擎 */
export async function runDailyTest(deps: DailyTestDeps, template: string): Promise<DailyTestSummary> {
  const cfg = deps.cfg();
  const router = deps.router();
  const sched = effectiveSchedule(cfg, template);
  const prompt = sched.prompt ?? (cfg.testPrompt?.trim() ? cfg.testPrompt : "请只回复：OK");
  const tpl = cfg.templates?.[template];
  const rtTpl = router.templates.get(template);
  const targets = cfg.instances.filter(i => i.template === template && i.enabled === true);

  const results: Record<string, { ok: boolean; status: number; error: string; transport?: boolean; exitName?: string }> = {};
  await runWithConcurrency(targets, sched.concurrency, async (inst) => {
    if (!tpl || !rtTpl) {
      results[inst.id] = { ok: false, status: 0, error: `未知模板：${template}` };
      return;
    }
    const model = pickTestModel(tpl, inst);
    const r = await runChatTest(router, rtTpl, inst, model, prompt, 64);
    results[inst.id] = { ok: r.ok, status: r.status, error: r.error, transport: r.transport, exitName: r.exitName };
  });

  // 失败 → gateway.fail（走冷却规则）；成功 → gateway.ok（清冷却）
  applyTestOutcomes(router, cfg, targets.map(i => ({
    id: i.id, ok: !!results[i.id]?.ok, status: results[i.id]?.status ?? 0, error: results[i.id]?.error,
    transport: results[i.id]?.transport, exitName: results[i.id]?.exitName,
  })));

  const health = router.status().health;
  const failed = targets.filter(i => !results[i.id]?.ok).map(i => i.id);
  const summary: DailyTestSummary = {
    at: new Date().toISOString(),
    template,
    total: targets.length,
    ok: targets.length - failed.length,
    cooled: failed.filter(id => (health[id]?.cooldownLeftMs ?? 0) > 0 || health[id]?.banned).length,
    failed,
  };
  const log = deps.log ?? ((e, d) => logSystem(e, d, "info"));
  log("daily_test", `template=${template} total=${summary.total} ok=${summary.ok} cooled=${summary.cooled}`
    + (failed.length ? ` failed=${failed.join(",")}` : ""));
  return summary;
}

export interface DailyTestScheduler {
  /** 启动调度（不再轮询：按下一个到点时间 setTimeout；无启用任务时零定时器） */
  start: (intervalMs?: number) => void;
  stop: () => void;
  /** 配置/实例变化后重算下一次唤醒时间（热重载/开关模板时调用） */
  reschedule: () => void;
  /** 手动跑一轮检查（测试用；生产由定时器到点调用） */
  tick: () => Promise<void>;
  /** 立即跑某个模板（面板按钮） */
  runNow: (template: string) => Promise<DailyTestSummary>;
  /** 导出状态（落盘用） */
  snapshot: () => Record<string, { lastRunAt: number; last: DailyTestSummary | null }>;
  status: () => {
    templates: Record<string, { schedule: ResolvedDailyTest; lastRunAt: number; last: DailyTestSummary | null }>;
    running: boolean;
    /** 下一次唤醒时间（epoch ms）；null = 没有任何启用的每日任务（零定时器） */
    nextRunAt: number | null;
  };
}

/**
 * 建调度器。内部只记「上次跑在哪天」和「上次结果」，都是内存态；
 * 调度参数每次 tick 现读 cfg，所以改配置/热重载立刻生效。
 */
export function createDailyTestScheduler(deps: DailyTestDeps): DailyTestScheduler {
  const lastRunAt = new Map<string, number>();
  const lastSummary = new Map<string, DailyTestSummary>();
  // 从磁盘恢复：重启后「今天已经跑过」这件事不该忘，否则一重启就再跑一遍
  for (const [t, v] of Object.entries(deps.seed ?? {})) {
    if (v?.lastRunAt) lastRunAt.set(t, v.lastRunAt);
    if (v?.last) lastSummary.set(t, v.last);
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let started = false;

  /** 该模板当前是否有启用的实例（没有就不值得为它起定时器/跑空任务） */
  const hasTargets = (cfg: AppConfig, template: string): boolean =>
    (cfg.instances ?? []).some((i: any) => i.template === template && i.enabled === true);

  /** 启动时把「今天已经过去的点」记成已跑：重启不该补跑一批测试 */
  const seed = (now = Date.now()): void => {
    const cfg = deps.cfg();
    for (const t of Object.keys(cfg.templates ?? {})) {
      const s = effectiveSchedule(cfg, t);
      if (!s.enabled || !hasTargets(cfg, t)) continue;
      const at = scheduledAt(now, s.hour, s.minute);
      if (now >= at) lastRunAt.set(t, at);
    }
  };

  /** 所有启用模板里最早的一个「下次该跑」时间；没有则 null */
  const computeNextWake = (now: number): number | null => {
    const cfg = deps.cfg();
    let next: number | null = null;
    for (const t of Object.keys(cfg.templates ?? {})) {
      const s = effectiveSchedule(cfg, t);
      if (!s.enabled || !hasTargets(cfg, t)) continue;
      const at = scheduledAt(now, s.hour, s.minute);
      const last = lastRunAt.get(t) ?? 0;
      let due: number;
      if (now < at) {
        due = last >= at ? nextDayAt(at) : at;
      } else {
        due = last < at ? now : nextDayAt(at);
      }
      if (next === null || due < next) next = due;
    }
    return next;
  };

  const nextDayAt = (at: number): number => {
    const d = new Date(at);
    d.setDate(d.getDate() + 1);
    return d.getTime();
  };

  const clearTimer = (): void => {
    if (timer) { clearTimeout(timer); timer = null; }
  };

  /** 按下一个到点时间重排定时器；没有任何启用任务 → 不创建定时器（零空转） */
  const scheduleNext = (): void => {
    clearTimer();
    if (!started) return;
    const now = Date.now();
    const next = computeNextWake(now);
    if (next === null) return;
    // 上限 24h：防止系统时间被改/休眠后一次性睡太久
    const delay = Math.max(0, Math.min(next - now, 24 * 60 * 60 * 1000));
    timer = setTimeout(async () => {
      timer = null;
      await tick();
      scheduleNext();
    }, delay);
    timer.unref?.();
  };

  const runNow = async (template: string): Promise<DailyTestSummary> => {
    const s = await runDailyTest(deps, template);
    const eff = effectiveSchedule(deps.cfg(), template);
    lastRunAt.set(template, scheduledAt(Date.now(), eff.hour, eff.minute));
    lastSummary.set(template, s);
    if (started) scheduleNext();
    return s;
  };

  const tick = async (): Promise<void> => {
    if (running) return;
    const now = Date.now();
    const cfg = deps.cfg();
    for (const t of Object.keys(cfg.templates ?? {})) {
      const s = effectiveSchedule(cfg, t);
      if (!s.enabled || !hasTargets(cfg, t)) continue;
      if (!isDue(now, s, lastRunAt.get(t) ?? 0)) continue;
      running = true;
      try {
        await runNow(t);
      } catch (e) {
        (deps.log ?? ((ev, d) => logSystem(ev, d, "warn")))("daily_test_failed",
          `template=${t} error=${String((e as Error)?.message ?? e).slice(0, 160)}`);
      } finally {
        running = false;
      }
    }
  };

  return {
    start(_intervalMs?: number) {
      started = true;
      seed();
      scheduleNext();
    },
    stop() {
      started = false;
      clearTimer();
    },
    reschedule() {
      scheduleNext();
    },
    tick,
    runNow,
    snapshot() {
      const out: Record<string, { lastRunAt: number; last: DailyTestSummary | null }> = {};
      for (const [t, at] of lastRunAt) out[t] = { lastRunAt: at, last: lastSummary.get(t) ?? null };
      return out;
    },
    status() {
      const cfg = deps.cfg();
      const templates: Record<string, { schedule: ResolvedDailyTest; lastRunAt: number; last: DailyTestSummary | null }> = {};
      for (const t of Object.keys(cfg.templates ?? {})) {
        templates[t] = {
          schedule: effectiveSchedule(cfg, t),
          lastRunAt: lastRunAt.get(t) ?? 0,
          last: lastSummary.get(t) ?? null,
        };
      }
      const now = Date.now();
      return { templates, running, nextRunAt: computeNextWake(now) };
    },
  };
}
