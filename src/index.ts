import { loadConfig } from "./config.ts";
import { createServer } from "./server.ts";
import { loadCounters } from "./monitor.ts";

/**
 * myrelay 入口。
 *
 * 用 Bun 跑（不要用 Node）：Bun 的 TLS ClientHello 就是网关用的指纹基础。
 *   bun run src/index.ts
 */
const cfg = loadConfig();
loadCounters(); // 累计计数从磁盘读回（重启不清零）
const server = createServer(cfg);

const rt = typeof Bun !== "undefined" ? `bun/${Bun.version}` : `node/${process.version}`;
console.log(
  `[${new Date().toISOString().slice(11, 19)}] myrelay listening on ${cfg.bind}:${cfg.port} ` +
    `templates=[${Object.keys(cfg.templates).join(",")}] instances=${cfg.instances.length} ` +
    `strategy=${cfg.strategy} cooldownMs=${cfg.cooldownMs} runtime=${rt}`,
);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(`\n[${new Date().toISOString().slice(11, 19)}] ${sig}, closing`);
    server.stop(true);
    process.exit(0);
  });
}
