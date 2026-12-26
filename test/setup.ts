/**
 * 测试全局前置（bunfig.toml 的 [test] preload）。
 *
 * 为什么需要：不少用例会**真实**调用 logSystem / logRequest ——
 *   - test/sticky-store.test.ts 故意喂坏 sticky.json → logSystem("sticky_load_failed", …, "warn")
 *   - test/monitor.test.ts    验证「日志写不进去要留痕」→ 直接写 system.log
 * 不把日志目录指走的话，在生产机上跑一次 `bun test` 就会往 logs/system.log 里
 * 塞测试噪音（`[WARN] sticky_load_failed` / `[ERROR] probe_ok`），面板上看
 * 就像真出过故障 —— 排查时会被带偏。
 *
 * 每个测试文件拿到自己的临时目录；进程退出时清掉。
 */
import { mkdtempSync, mkdirSync, rmSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLogPath } from "../src/monitor.ts";

const dir = mkdtempSync(join(tmpdir(), "myrelay-test-logs-"));
mkdirSync(dir, { recursive: true });
setLogPath(dir);
// 让用例清理时能回到「测试目录」，而不是真实 logs/
process.env.MYRELAY_TEST_LOG_DIR = dir;

// 顺手清掉上一轮残留（进程被 kill 时 exit 钩子不会跑，否则 /tmp 会积一堆）
try {
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith("myrelay-test-logs-")) continue;
    const p = join(tmpdir(), name);
    if (Date.now() - statSync(p).mtimeMs > 3_600_000) rmSync(p, { recursive: true, force: true });
  }
} catch { /* 清理旧残留失败不影响本次测试 */ }

process.on("exit", () => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响测试结论 */ }
});
