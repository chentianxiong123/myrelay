#!/usr/bin/env bun
/**
 * myrelay 运维 CLI。
 * 用法：bun run src/cli/index.ts <command> [args]
 *
 *   status                 服务状态（supervisor + /health + 版本）
 *   health                 健康检查
 *   start | stop | restart 服务控制（优先 supervisor）
 *   logs <type> [n]        查看日志（system/requests/errors/runtime）
 *   config get <key>       读 config.json（支持点路径，如 port / panelLogin）
 *   config set <key> <val> 写 config.json（原子写，重启生效）
 *   backup                 备份 config.json + logs 到 backup/
 *   version                版本 + git hash
 */
import { readConfigFile, updateConfigFile } from "../config.ts";
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

function sh(cmd: string[], opts: { cwd?: string } = {}) {
  return spawnSync(cmd[0], cmd.slice(1), { encoding: "utf8", cwd: opts.cwd ?? root });
}

function hasSupervisor(): boolean {
  const r = sh(["supervisorctl", "status", "myrelay"]);
  return r.status === 0 && r.stdout.includes("myrelay");
}

function readVersion(): string {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const g = sh(["git", "rev-parse", "--short", "HEAD"]);
  return `${pkg.version}${g.status === 0 ? " (" + g.stdout.trim() + ")" : ""}`;
}

function getByPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), obj);
}

function port(): number {
  try { return readConfigFile()?.port ?? 8787; } catch { return 8787; }
}

/* ── 子命令 ── */

function cmdStatus() {
  if (hasSupervisor()) {
    const r = sh(["supervisorctl", "status", "myrelay"]);
    console.log("service: " + r.stdout.trim());
  } else {
    console.log("service: supervisor 未管理（用 scripts/start.sh 或直接 bun 跑）");
  }
  const r = sh(["curl", "-sf", "--max-time", "5", `http://127.0.0.1:${port()}/health`]);
  console.log("health:  " + (r.status === 0 ? "OK" : "FAIL"));
  console.log("version: " + readVersion());
}

function cmdHealth() {
  const r = sh(["curl", "-sf", "--max-time", "5", `http://127.0.0.1:${port()}/health`]);
  if (r.status === 0) { console.log("OK"); return; }
  console.error("FAIL"); process.exit(1);
}

function cmdService(action: string) {
  if (hasSupervisor()) {
    const r = sh(["supervisorctl", action, "myrelay"]);
    console.log(r.stdout.trim() || r.stderr.trim());
    if (r.status !== 0) process.exit(1);
  } else {
    const r = sh(["bash", join(root, "scripts", `${action}.sh`)]);
    if (r.status !== 0) { console.error(r.stderr.trim()); process.exit(1); }
  }
}

function cmdLogs(type: string, n: number) {
  const f = join(root, "logs", `${type}.log`);
  if (!existsSync(f)) { console.error(`无日志文件：logs/${type}.log`); process.exit(1); }
  console.log(readFileSync(f, "utf8").split("\n").slice(-n).join("\n"));
}

async function cmdConfig(args: string[]) {
  const [sub, key, value] = args;
  if (sub === "get") {
    const v = getByPath(readConfigFile(), key ?? "");
    console.log(JSON.stringify(v ?? null, null, 2));
    return;
  }
  if (sub === "set") {
    if (!key || value === undefined) { console.error("用法：config set <key> <value>"); process.exit(1); }
    let parsed: unknown = value;
    try { parsed = JSON.parse(value); } catch { /* 按字符串 */ }
    await updateConfigFile((raw) => {
      const ks = key.split(".");
      let o = raw as Record<string, unknown>;
      for (let i = 0; i < ks.length - 1; i++) o = (o[ks[i]] ??= {}) as Record<string, unknown>;
      o[ks[ks.length - 1]] = parsed;
      return raw;
    });
    console.log(`已写 ${key} = ${JSON.stringify(parsed)}（重启生效：bun run src/cli/index.ts restart）`);
    return;
  }
  console.error("用法：config get <key> | config set <key> <value>");
  process.exit(1);
}

function cmdBackup() {
  const ts = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  mkdirSync(join(root, "backup"), { recursive: true });
  const out = join(root, "backup", `myrelay-${ts}.tgz`);
  const r = sh(["tar", "czf", out, "config.json", "logs/"], { cwd: root });
  if (r.status !== 0) { console.error("备份失败：", r.stderr.trim()); process.exit(1); }
  console.log("已备份：" + out);
}

function usage() {
  console.log(`myrelay CLI ${readVersion()}

用法：bun run src/cli/index.ts <command> [args]

  status                  服务状态（supervisor + /health + 版本）
  health                  健康检查
  start | stop | restart  服务控制（优先 supervisor）
  logs <type> [n]         查看日志（system/requests/errors/runtime）
  config get <key>        读 config.json（点路径）
  config set <key> <val>  写 config.json（重启生效）
  backup                  备份 config.json + logs
  version                 版本 + git hash`);
}

/* ── 入口 ── */

const [cmd, ...rest] = process.argv.slice(2);

switch (cmd) {
  case "status": cmdStatus(); break;
  case "health": cmdHealth(); break;
  case "start": case "stop": case "restart": cmdService(cmd); break;
  case "logs": cmdLogs(rest[0] ?? "system", Number(rest[1] ?? 100)); break;
  case "config": await cmdConfig(rest); break;
  case "backup": cmdBackup(); break;
  case "version": console.log(readVersion()); break;
  default: usage(); if (cmd) process.exit(1);
}
