import { loadConfig } from "./config.ts";
import { createServer } from "./server.ts";
import { flushSticky } from "./sticky-store.ts";
import { configureStats, configureMonitor } from "./monitor.ts";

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

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(`\n[${new Date().toISOString().slice(11, 19)}] ${sig}, closing`);
    // 退出前把 sticky pin 落盘（force：不管版本号变没变都写）
    flushSticky(true);
    server.stop(true);
    process.exit(0);
  });
}
