import { loadConfig } from "./config.ts";
import { createServer } from "./server.ts";
import { configureStats, configureMonitor } from "./monitor.ts";
import { cleanupExpiredStores, SESSION_CLEANUP_INTERVAL_MS } from "./session.ts";

/**
 * myrelay 入口。
 *
 * 用 Bun 跑（不要用 Node）：Bun 的 TLS ClientHello 就是网关用的指纹基础。
 *   bun run src/index.ts
 */
const cfg = loadConfig();
configureStats(cfg.stats); // 先确定状态桶粒度，再读历史计数（粒度变化时旧桶会被忽略）
configureMonitor(cfg.monitor); // 面板红绿灯口径（错误率阈值）
const server = createServer(cfg);

const rt = typeof Bun !== "undefined" ? `bun/${Bun.version}` : `node/${process.version}`;
console.log(
  `[${new Date().toISOString().slice(11, 19)}] myrelay listening on ${cfg.bind}:${cfg.port} ` +
    `templates=[${Object.keys(cfg.templates).join(",")}] instances=${cfg.instances.length} ` +
    `strategy=${cfg.strategy} cooldownMs=${cfg.cooldownMs} ` +
    `stats=${cfg.stats.blockCount}x${cfg.stats.blockMinutes}m runtime=${rt}`,
);

// 会话 store 定期清理：4 个 store（runtime / assistant / firstUser / continuation）
// 按 SESSION_TTL_MS 过期回收。不接的话 store 只增不减，长跑会一直涨。
// 定时器 unref —— 不因为这个定时器而阻止进程退出。
const sessionSweeper = setInterval(() => {
  cleanupExpiredStores();
}, SESSION_CLEANUP_INTERVAL_MS);
sessionSweeper.unref?.();

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(`\n[${new Date().toISOString().slice(11, 19)}] ${sig}, closing`);
    server.stop(true);
    process.exit(0);
  });
}
