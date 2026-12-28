/**
 * 运行时状态的持久化：冷却 / 失败计数 / 隔离 / 每日任务的上次运行时间。
 *
 * 为什么需要：这些状态原来全在内存里 —— 进程重启（supervisor、面板「重启」、
 * 甚至一次 config 热重载都会重建 Router）之后就全忘了。于是「429 已冻结 24 小时」
 * 这种判断在重启后立刻失效，坏实例又回到池子里被真实请求继续打。
 *
 * 落盘策略：改动后 debounce 写一次（原子写 tmp + rename），进程退出前再同步写一次。
 * 文件放在项目根 `state.json`（已 gitignore），与日志目录无关 —— 清日志不该顺手把状态清了。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectRoot } from "./config.ts";

export interface PersistedHealth {
  /** 冷却到什么时候（epoch ms）；0 = 不冷却 */
  cooldownUntil: number;
  fails: number;
  banned?: boolean;
  banRule?: string;
}

export interface PersistedDailyTest {
  /** 上次跑的时间（epoch ms），用来判断「今天跑过没」 */
  lastRunAt: number;
  last?: { at: string; total: number; ok: number; cooled: number; failed: string[] } | null;
}

export interface PersistedState {
  version: 1 | 2;
  savedAt: string;
  /** 实例级健康（冷却/失败/隔离） */
  health: Record<string, PersistedHealth>;
  /** 出口连通性健康（key = 出口名） */
  exitHealth?: Record<string, PersistedHealth>;
  /** 实例×出口的额度/可用性健康（key = `${instanceId}\0${exitName}`） */
  pairHealth?: Record<string, PersistedHealth>;
  dailyTest?: Record<string, PersistedDailyTest>;
}

export function statePath(): string {
  return join(projectRoot(), "state.json");
}

/**
 * 读状态。任何异常都当「没有状态」处理 —— 状态文件坏了不该拦住服务启动，
 * 但要留一条 stderr 痕迹（不然又是「静默失败」）。
 */
export function loadState(file = statePath()): PersistedState | null {
  try {
    if (!existsSync(file)) return null;
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object" || !raw.health || typeof raw.health !== "object") return null;
    return {
      version: 2,
      savedAt: typeof raw.savedAt === "string" ? raw.savedAt : new Date(0).toISOString(),
      health: sanitizeHealth(raw.health),
      exitHealth: sanitizeHealth(raw.exitHealth ?? {}),
      pairHealth: sanitizeHealth(raw.pairHealth ?? {}),
      dailyTest: raw.dailyTest && typeof raw.dailyTest === "object" ? raw.dailyTest : {},
    };
  } catch (e) {
    console.error(`[myrelay] 状态文件读取失败（${file}）：${String((e as Error)?.message ?? e).slice(0, 160)}`);
    return null;
  }
}

/** 只保留结构正确的条目，并丢掉过期的冷却（过期的没必要带回来） */
export function sanitizeHealth(raw: Record<string, any>, now = Date.now()): Record<string, PersistedHealth> {
  const out: Record<string, PersistedHealth> = {};
  for (const [id, h] of Object.entries(raw ?? {})) {
    if (!h || typeof h !== "object") continue;
    const cooldownUntil = Number(h.cooldownUntil);
    const fails = Number(h.fails);
    const entry: PersistedHealth = {
      cooldownUntil: Number.isFinite(cooldownUntil) && cooldownUntil > now ? cooldownUntil : 0,
      fails: Number.isFinite(fails) && fails > 0 ? Math.floor(fails) : 0,
    };
    if (h.banned === true) entry.banned = true;
    if (typeof h.banRule === "string" && h.banRule) entry.banRule = h.banRule;
    // 什么都没剩的条目不用存（既没冷却也没失败也没隔离）
    if (!entry.cooldownUntil && !entry.fails && !entry.banned) continue;
    out[id] = entry;
  }
  return out;
}

/** 原子写：先写 .tmp 再 rename，避免进程被杀时留下半个 JSON */
export function saveState(state: PersistedState, file = statePath()): boolean {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...state, version: 2, savedAt: new Date().toISOString() }, null, 1));
    renameSync(tmp, file);
    return true;
  } catch (e) {
    console.error(`[myrelay] 状态文件写入失败（${file}）：${String((e as Error)?.message ?? e).slice(0, 160)}`);
    return false;
  }
}

/** 合并两个状态快照：health 按 id 覆盖，dailyTest 取较晚的 lastRunAt */
export function mergeState(a: PersistedState | null, b: PersistedState | null): PersistedState {
  const health = { ...(a?.health ?? {}), ...(b?.health ?? {}) };
  const exitHealth = { ...(a?.exitHealth ?? {}), ...(b?.exitHealth ?? {}) };
  const pairHealth = { ...(a?.pairHealth ?? {}), ...(b?.pairHealth ?? {}) };
  const dailyTest: Record<string, PersistedDailyTest> = { ...(a?.dailyTest ?? {}) };
  for (const [k, v] of Object.entries(b?.dailyTest ?? {})) {
    const prev = dailyTest[k];
    dailyTest[k] = !prev || (v?.lastRunAt ?? 0) >= (prev.lastRunAt ?? 0) ? v : prev;
  }
  return { version: 2, savedAt: new Date().toISOString(), health, exitHealth, pairHealth, dailyTest };
}
