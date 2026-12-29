/**
 * sticky pin 落盘。
 *
 * 为什么需要：sticky 是纯内存的，重启后所有会话重新负载均衡 →
 * 上游 prompt cache 集体变冷（首 token 变慢 + 费用上升）。
 *
 * 写盘策略（关键是别把磁盘写爆）：
 *   - **不按请求写**。每个请求都会刷新 pinnedAt，按请求写 = 每秒几十次 fsync。
 *   - 定时器每 30 秒比对 Gateway.stickyVersion，变了才写。
 *   - 退出信号（SIGINT/SIGTERM）时强制写一次。
 *   - 写盘前先剪掉已过期的条目，文件不会无限增长。
 *
 * 原子性：先写 `<file>.tmp` 再 rename。进程在写盘中途被杀，最多丢一次快照，
 * 不会留下半个 JSON 让下次启动读崩。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectRoot } from "./config.ts";
import { logSystem } from "./monitor.ts";
import type { StickyEntry } from "./gateway.ts";

const FILE_VERSION = 1;

/** 测试用：把落盘路径指到临时文件，避免测试写坏真实 pin。传 null 恢复默认。 */
let overridePath: string | null = null;
export function __setStickyFilePath(p: string | null): void {
  overridePath = p;
}

/** 落盘文件路径：logs/sticky.json（clearLogs 只清 requests/system，不会动它）。 */
export function stickyFilePath(): string {
  return overridePath ?? join(projectRoot(), "logs", "sticky.json");
}

interface FileShape {
  version: number;
  savedAt: number;
  pins: Record<string, StickyEntry>;
}

/** 过期判定：与 Gateway.expired() 同语义（空闲超时，不是绝对寿命）。 */
function isExpired(entry: StickyEntry, ttlSeconds: number, now: number): boolean {
  return now - entry.pinnedAt > ttlSeconds * 1000;
}

/**
 * 读落盘的 pin。
 *
 * 文件不存在 = 首次启动，正常返回空 Map。
 * 文件损坏 = 记一条 warn 日志并返回空 Map（不静默吞掉，下次启动能看见）。
 */
export function loadSticky(ttlSeconds: number, now: number = Date.now()): Map<string, StickyEntry> {
  const out = new Map<string, StickyEntry>();
  const file = stickyFilePath();
  if (!existsSync(file)) return out;

  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    logSystem("sticky_load_failed", `${file}: 读取失败 ${String(e).slice(0, 120)}`, "warn");
    return out;
  }

  let data: FileShape;
  try {
    data = JSON.parse(text) as FileShape;
  } catch (e) {
    logSystem("sticky_load_failed", `${file}: JSON 解析失败 ${String(e).slice(0, 120)}`, "warn");
    return out;
  }

  if (!data || typeof data !== "object" || !data.pins || typeof data.pins !== "object") {
    logSystem("sticky_load_failed", `${file}: 结构不对（缺 pins）`, "warn");
    return out;
  }

  let expired = 0;
  let bad = 0;
  for (const [key, raw] of Object.entries(data.pins)) {
    const entry = raw as StickyEntry;
    if (
      !entry ||
      typeof entry.instanceId !== "string" ||
      !entry.instanceId ||
      typeof entry.pinnedAt !== "number" ||
      !Number.isFinite(entry.pinnedAt)
    ) {
      bad++;
      continue;
    }
    if (isExpired(entry, ttlSeconds, now)) {
      expired++;
      continue;
    }
    out.set(key, entry.failed === true
      ? { instanceId: entry.instanceId, pinnedAt: entry.pinnedAt, failed: true }
      : { instanceId: entry.instanceId, pinnedAt: entry.pinnedAt });
  }

  logSystem(
    "sticky_load",
    `载入 ${out.size} 条 pin（丢弃过期 ${expired} 条${bad ? `、形状非法 ${bad} 条` : ""}）`,
    "info",
  );
  return out;
}

/** 原子写：先写 .tmp 再 rename。剪掉过期条目后再落盘。 */
export function saveSticky(map: Map<string, StickyEntry>, ttlSeconds: number, now: number = Date.now()): void {
  const file = stickyFilePath();
  const pins: Record<string, StickyEntry> = {};
  for (const [key, entry] of map) {
    if (isExpired(entry, ttlSeconds, now)) continue;
    pins[key] = entry;
  }
  const payload: FileShape = { version: FILE_VERSION, savedAt: now, pins };
  const tmp = `${file}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(payload), "utf8");
    renameSync(tmp, file);
  } catch (e) {
    // 写盘失败不影响请求处理，但必须记日志（否则下次启动悄悄丢 pin）
    logSystem("sticky_save_failed", `${file}: ${String(e).slice(0, 160)}`, "error");
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* 清临时文件失败无所谓 */ }
  }
}

// ---------------------------------------------------------------------------
// 绑定当前 Gateway，供定时器和退出信号调用
// ---------------------------------------------------------------------------

interface Source {
  getMap: () => Map<string, StickyEntry>;
  getVersion: () => number;
  ttlSeconds: number;
}

let source: Source | null = null;
let lastSavedVersion = -1;
/** 是否允许落盘（由 server 按 config.sticky.persist 设置；默认 true 保持库层行为/单测） */
let persistEnabled = true;

export function setStickyPersistEnabled(v: boolean): void {
  persistEnabled = v;
}

export function isStickyPersistEnabled(): boolean {
  return persistEnabled;
}

/** 绑定（或换绑）当前 Gateway。热重载重建 Router 后要重新绑定。 */
export function bindStickySource(
  getMap: () => Map<string, StickyEntry>,
  getVersion: () => number,
  ttlSeconds: number,
): void {
  source = { getMap, getVersion, ttlSeconds };
}

/** 解绑（测试用）。 */
export function resetStickyBinding(): void {
  source = null;
  lastSavedVersion = -1;
  persistEnabled = true;
}

/**
 * 落盘一次。
 *
 * @param force true = 不管版本号变没变都写（退出信号用）
 * @returns 是否真的写了
 */
export function flushSticky(force = false): boolean {
  if (!source) return false;
  if (!persistEnabled) return false;
  const rev = source.getVersion();
  if (!force && rev === lastSavedVersion) return false;
  saveSticky(source.getMap(), source.ttlSeconds);
  lastSavedVersion = rev;
  return true;
}
