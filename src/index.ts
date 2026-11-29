import { loadConfig } from "./config.ts";
import { createServer } from "./server.ts";
import { cleanupExpiredStores, SESSION_TTL_MS, SESSION_CLEANUP_INTERVAL_MS } from "./session.ts";

/**
 * zen-bridge 入口。
 *
 * 用 Bun 跑（不要用 Node）：Bun 的 TLS ClientHello 本身就是上游认的那个指纹。
 *   bun run src/index.ts
 */
const cfg = loadConfig();
const server = createServer(cfg);

const rt = typeof Bun !== "undefined" ? `bun/${Bun.version}` : `node/${process.version}`;
console.log(
  `[${new Date().toISOString().slice(11, 19)}] zen-bridge listening on ${cfg.bind}:${cfg.port} ` +
    `providers=[${Object.keys(cfg.providers).join(",")}] ` +
    `strategy=${cfg.strategy} stickyLimit=${cfg.stickyLimit} runtime=${rt}`,
);

// session 缓存定期清过期条目（照 9router：TTL 2h，清理周期 30min）
const cleanup = setInterval(
  () => cleanupExpiredStores(cfg.sessionTtlMs || SESSION_TTL_MS),
  cfg.sessionTtlMs ? SESSION_CLEANUP_INTERVAL_MS : SESSION_CLEANUP_INTERVAL_MS,
);
if (typeof cleanup.unref === "function") cleanup.unref();

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(`\n[${new Date().toISOString().slice(11, 19)}] ${sig}, closing`);
    clearInterval(cleanup);
    server.stop(true);
    process.exit(0);
  });
}