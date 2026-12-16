#!/usr/bin/env bun
/**
 * myrelay 运维 CLI —— 全功能配置可控。
 * 用法：bun run src/cli/index.ts <command> [args]
 *
 *   status                 服务状态（supervisor + /health + 版本）
 *   health                 健康检查
 *   start | stop | restart 服务控制（优先 supervisor）
 *   logs <type> [n]        查看日志（system/requests/errors/runtime）
 *   config get <key>       读配置（点路径，如 port、instances.0.id）
 *   config set <key> <val> 写配置（JSON 值；服务热重载生效）
 *   config show            完整配置（密钥脱敏）
 *   config path            config.json 路径
 *   instances list         实例列表（id/模板/启用/出口）
 *   instances enable <id>  启用实例
 *   instances disable <id> 禁用实例
 *   pools list             代理池列表
 *   settings               显示全局设置
 *   settings set <k> <v>   改全局设置（等价 config set <k> <v>）
 *   backup                 备份 config.json + logs 到 backup/
 *   version                版本 + git hash
 */
import { readConfigFile, updateConfigFile, configPath } from "../config.ts";
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const SETTING_KEYS = ["port", "bind", "token", "logLevel", "strategy", "sticky", "cooldownMs", "quotaCooldownMs", "autoCheckUpgrade", "panelLogin", "panelPassword"];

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

/** 脱敏：apiKeys / token / panelPassword / password 等有值时显示 *** */
function mask(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(mask);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (/apiKey|apiKeys|panelPassword|password|secret|^token$/i.test(k)) o[k] = val ? "***" : val;
      else o[k] = mask(val);
    }
    return o;
  }
  return v;
}

function usage() {
  console.log(`myrelay CLI ${readVersion()}

用法：bun run src/cli/index.ts <command> [args]

  status                  服务状态（supervisor + /health + 版本）
  health                  健康检查
  start | stop | restart  服务控制（优先 supervisor）
  logs <type> [n]         查看日志（system/requests/errors/runtime）
  config get <key>        读配置（点路径）
  config set <key> <val>  写配置（JSON 值，服务热重载生效）
  config show             完整配置（密钥脱敏）
  config path             config.json 路径
  instances list          实例列表
  instances enable <id>   启用实例
  instances disable <id>  禁用实例
  pools list              代理池列表
  settings                显示全局设置
  settings set <k> <v>    改全局设置（热重载生效）
  backup                  备份 config.json + logs
  version                 版本 + git hash`);
}

/* ── 子命令 ── */

function cmdStatus() {
  if (hasSupervisor()) {
    console.log("service: " + sh(["supervisorctl", "status", "myrelay"]).stdout.trim());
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
    console.log(JSON.stringify(getByPath(readConfigFile(), key ?? "") ?? null, null, 2));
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
    console.log(`已写 ${key} = ${JSON.stringify(parsed)}（服务热重载生效）`);
    return;
  }
  if (sub === "show") { console.log(JSON.stringify(mask(readConfigFile()), null, 2)); return; }
  if (sub === "path") { console.log(configPath()); return; }
  console.error("用法：config get <key> | config set <key> <val> | config show | config path");
  process.exit(1);
}

async function cmdInstances(args: string[]) {
  const [sub, id] = args;
  if (sub === "list") {
    const insts = (readConfigFile()?.instances ?? []) as Array<Record<string, unknown>>;
    console.log("id\ttemplate\tenabled\tproxies\tname");
    for (const i of insts) {
      console.log([i.id, i.template, i.enabled ? "on" : "off", ((i.proxies as string[]) ?? []).join(",") || "-", i.name ?? ""].join("\t"));
    }
    return;
  }
  if ((sub === "enable" || sub === "disable") && id) {
    const val = sub === "enable";
    let found = false;
    await updateConfigFile((raw) => {
      const arr = (raw.instances ?? []) as Array<Record<string, unknown>>;
      const t = arr.find((x) => x.id === id);
      if (!t) throw new Error("实例不存在: " + id);
      found = true;
      t.enabled = val;
      return raw;
    });
    if (found) console.log(`实例 ${id} 已${val ? "启用" : "禁用"}（热重载生效）`);
    return;
  }
  console.error("用法：instances list | instances enable <id> | instances disable <id>");
  process.exit(1);
}

function cmdPools(args: string[]) {
  if (args[0] !== "list") { console.error("用法：pools list"); process.exit(1); }
  const pools = (readConfigFile()?.proxyPools ?? {}) as Record<string, Record<string, unknown>>;
  if (Object.keys(pools).length === 0) { console.log("（无代理池）"); return; }
  console.log("name\ttype\taddress");
  for (const [name, p] of Object.entries(pools)) {
    console.log([name, p?.type ?? "", p?.address ?? p?.addr ?? ""].join("\t"));
  }
}

async function cmdSettings(args: string[]) {
  const cfg = readConfigFile() as Record<string, unknown>;
  if (args[0] === "set") {
    const [key, value] = [args[1], args[2]];
    if (!key || value === undefined) { console.error("用法：settings set <key> <value>"); process.exit(1); }
    let parsed: unknown = value;
    try { parsed = JSON.parse(value); } catch { /* 按字符串 */ }
    await updateConfigFile((raw) => { (raw as Record<string, unknown>)[key] = parsed; return raw; });
    console.log(`settings ${key} = ${JSON.stringify(parsed)}（热重载生效）`);
    return;
  }
  for (const k of SETTING_KEYS) {
    const v = cfg[k];
    if (v === undefined) continue;
    const shown = /token|panelPassword|password|secret/i.test(k) && v ? "***" : v;
    console.log(`${k} = ${JSON.stringify(shown)}`);
  }
}

function cmdBackup() {
  const ts = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  mkdirSync(join(root, "backup"), { recursive: true });
  const out = join(root, "backup", `myrelay-${ts}.tgz`);
  const r = sh(["tar", "czf", out, "config.json", "logs/"], { cwd: root });
  if (r.status !== 0) { console.error("备份失败：", r.stderr.trim()); process.exit(1); }
  console.log("已备份：" + out);
}

/* ── 入口 ── */

const [cmd, ...rest] = process.argv.slice(2);

switch (cmd) {
  case "status": cmdStatus(); break;
  case "health": cmdHealth(); break;
  case "start": case "stop": case "restart": cmdService(cmd); break;
  case "logs": cmdLogs(rest[0] ?? "system", Number(rest[1] ?? 100)); break;
  case "config": await cmdConfig(rest); break;
  case "instances": await cmdInstances(rest); break;
  case "pools": cmdPools(rest); break;
  case "settings": await cmdSettings(rest); break;
  case "backup": cmdBackup(); break;
  case "version": console.log(readVersion()); break;
  default: usage(); if (cmd) process.exit(1);
}
