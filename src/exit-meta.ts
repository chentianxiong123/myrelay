/**
 * 出口的「物理事实」缓存：IP、连续可用起点、最近失败时间。
 *
 * 出口的诉求是「稳定 IP」—— 但 IP 只能实测出来（/api/exit/test 的返回值），
 * 测完不存就丢了。所以这里落一份小缓存，页面直接显示。
 * 与 state.json（冷却/额度健康）分开：那是运行态判定，这是展示用事实。
 */
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./config.ts";

export interface ExitMeta {
  ip?: string;
  ipAt?: number;
  /** 连续可用的起点（epoch ms）；失败时清空 */
  okSince?: number;
  lastFailAt?: number;
}

let cache: Record<string, ExitMeta> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

let customPath: string | null = null;

function filePath(): string {
  return customPath ?? join(projectRoot(), "exit-meta.json");
}

/** 测试用：把缓存文件指到临时目录，避免往仓库根目录写 */
export function setExitMetaFile(p: string | null): void {
  customPath = p;
  cache = null;
}

function load(): Record<string, ExitMeta> {
  if (cache) return cache;
  let parsed: Record<string, ExitMeta> = {};
  try {
    const p = filePath();
    if (existsSync(p)) {
      const raw = JSON.parse(readFileSync(p, "utf8"));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) parsed = raw as Record<string, ExitMeta>;
    }
  } catch {
    parsed = {};
  }
  cache = parsed;
  return parsed;
}

function flush(): void {
  try {
    const p = filePath();
    const tmp = `${p}.tmp`;
    writeFileSync(tmp, JSON.stringify(cache ?? {}, null, 2), "utf8");
    renameSync(tmp, p);
  } catch { /* 展示用缓存，写失败不影响主流程 */ }
}

function scheduleFlush(): void {
  if (timer) return;
  timer = setTimeout(() => { timer = null; flush(); }, 500);
  // 别把进程钉在事件循环里
  if (typeof (timer as any)?.unref === "function") (timer as any).unref();
}

export function getAllExitMeta(): Record<string, ExitMeta> {
  return { ...load() };
}

export function getExitMeta(name: string): ExitMeta | null {
  return load()[name] ?? null;
}

/** 记录一次出口实测结果：成功记 IP 与连续可用起点，失败记失败时间并清起点。 */
export function recordExitTest(name: string, ok: boolean, ip?: string): void {
  const m = load();
  const cur = m[name] ?? {};
  const now = Date.now();
  if (ok) {
    cur.okSince = cur.okSince ?? now;
    if (ip) { cur.ip = ip; cur.ipAt = now; }
  } else {
    cur.okSince = undefined;
    cur.lastFailAt = now;
  }
  m[name] = cur;
  scheduleFlush();
}

/** 删除出口时清掉它的缓存 */
export function forgetExit(name: string): void {
  const m = load();
  if (!(name in m)) return;
  delete m[name];
  scheduleFlush();
}

export function flushExitMeta(): void {
  if (timer) { clearTimeout(timer); timer = null; }
  flush();
}
