import { loadConfigForStartup, configPath, ConfigParseError } from "./config.ts";
import type { AppConfig } from "./config.ts";
import { createServer } from "./server.ts";
import { flushSticky } from "./sticky-store.ts";
import { configureStats, configureMonitor, logSystem } from "./monitor.ts";

/**
 * myrelay 入口。
 *
 * 用 Bun 跑（不要用 Node）：Bun 的 TLS ClientHello 就是网关用的指纹基础。
 *   bun run src/index.ts
 */

/**
 * 起不来就起不来，但必须说清楚为什么。
 *
 * 以前的链路：loadJson 把坏 JSON 吞成 `{}` → loadConfig 得到 0 实例 →
 * createServer 正常建起来 → 服务对外全部 503，日志里只有一行看起来完全正常的
 * `config_reload instances=0 templates=0`。「起不来」伪装成「起来了但什么都不干」，
 * 这是最坏的一种 —— 比直接崩掉难查得多。
 *
 * 现在：坏 config 直接 exit 1。stderr 打一段能照着修的话，同时写一条 system.log
 * （日志目录与 config 无关，所以这时候还写得进去），supervisor 会把它标成 FATAL，
 * 原因留在 bridge.err.log 里。
 */
function fatalStartup(e: unknown): never {
  const isParse = e instanceof ConfigParseError;
  const path = isParse ? e.path : configPath();
  const reason = isParse ? e.reason : String((e as Error)?.message ?? e);
  const line = "═".repeat(66);
  logSystem("startup_failed", `${path}：${reason}`, "error");
  console.error(
    [
      "",
      line,
      " myrelay 启动失败：配置不可用，拒绝启动",
      line,
      `  文件：${path}`,
      `  原因：${reason}`,
      "",
      "  修好 config.json 再启动。若是误改，从备份里取回：",
      "    ls -t backup/*.tgz | head -1     # 解压后取 config.json",
      "",
      "  不带着空配置继续跑 —— 那样服务对外全部 503，",
      "  日志里却只有一行看起来正常的 config_reload instances=0。",
      line,
      "",
    ].join("\n"),
  );
  process.exit(1);
}

let cfg: AppConfig;
try {
  cfg = loadConfigForStartup().cfg;
} catch (e) {
  fatalStartup(e);
}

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
