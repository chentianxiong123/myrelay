#!/usr/bin/env bun
/**
 * myrelay 运维 CLI —— 全功能配置可控，跟项目走（相对路径解析，不写死机器）。
 * 用法：bun run src/cli/index.ts <command> [args]
 *
 *   status / health / start|stop|restart / version
 *   logs <type> [n]
 *   config get <key> | config set <key> <val> | config show | config path | config validate
 *   instances list | instances add <tpl> <id> [--enable] | instances enable|disable <id> | instances remove <id>
 *   pools list | pools add <name> <type> <addr> | pools remove <name>
 *   templates list
 *   settings | settings set <k> <v>
 *   stats                  概览（走服务 /api/stats/summary，自动登录）
 *   unban <id>             解除冷却/隔离（走服务 /api/instance/unban）
 *   backup
 *
 * 配置一致性：直接读写 config.json（服务实际读的同一份），写盘后服务按请求热重载。
 * 登录：CLI 本地文件系统操作免登录；走 HTTP 的管理操作自动带 panelLogin/panelPassword 登录。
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
  try {
    return readConfigFile()?.port ?? 8787;
  } catch (e) {
    // CLI 要连的是哪台服务由 config.json 的 port 决定；读不出来就别瞎猜 8787
    console.error(`读不出 config.json 里的端口：${String(e).slice(0, 240)}`);
    process.exit(1);
  }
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

/** 走服务 HTTP API；panelLogin 开启时自动带凭证登录（本地 config 有，合法） */
async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const cfg = readConfigFile() as Record<string, unknown> | null;
  const base = `http://127.0.0.1:${cfg?.port ?? 8787}`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cfg?.panelLogin && cfg?.panelPassword) {
    const lr = await fetch(`${base}/api/login`, {
      method: "POST", headers,
      body: JSON.stringify({ username: cfg.panelLogin, password: cfg.panelPassword }),
    });
    const hdrs = lr.headers as unknown as { getSetCookie?: () => string[] };
    const cookies = hdrs.getSetCookie?.() ?? [];
    if (cookies.length) headers.cookie = cookies.map((c) => c.split(";")[0]).join("; ");
  }
  const r = await fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status}`);
  return r.json() as T;
}

function usage() {
  console.log(`myrelay CLI ${readVersion()}

用法：bun run src/cli/index.ts <command> [args]

  status / health / start | stop | restart / version
  logs <type> [n]                 日志（system/requests/errors/runtime）
  config get <key>                读配置（点路径）
  config set <key> <val>          写配置（JSON 值，热重载生效）
  config show                     完整配置（密钥脱敏）
  config path                     config.json 路径
  config validate                 校验 config.json
  instances list                  实例列表
  instances add <tpl> <id> [--enable]  加实例
  instances enable|disable <id>   启用/禁用实例
  instances remove <id>           删实例
  pools list                      代理池列表（含 worker 订阅池）
  pools add <name> <type> <addr>  加池（type: http/socks5/本机）
  pools remove <name>             删池
  mihomo status                    mihomo 控制面：订阅 / worker / 内存
  mihomo worker [sync]             worker 状态 / 重新生成（订阅刷新后跑）
  mihomo nodes [订阅]              mihomo 节点列表（只读）
  quota <pool> <instance>          测额度：用实例身份对池内每个节点发真实请求
  templates list                  模板列表
  settings / settings set <k> <v> 全局设置查看/修改
  stats                           概览（走服务 API）
  unban <id>                      解除冷却/隔离（走服务 API）
  backup                          备份 config.json + logs
`);
}

/* ── 子命令 ── */

function cmdStatus() {
  if (hasSupervisor()) console.log("service: " + sh(["supervisorctl", "status", "myrelay"]).stdout.trim());
  else console.log("service: supervisor 未管理（用 scripts/start.sh 或直接 bun 跑）");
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
    console.log(`已写 ${key} = ${JSON.stringify(parsed)}（热重载生效）`);
    return;
  }
  if (sub === "show") { console.log(JSON.stringify(mask(readConfigFile()), null, 2)); return; }
  if (sub === "path") { console.log(configPath()); return; }
  if (sub === "validate") {
    try {
      const cfg = readConfigFile();
      const errs: string[] = [];
      if (!cfg?.port) errs.push("缺 port");
      if (!Array.isArray(cfg?.instances)) errs.push("instances 非数组");
      if (!cfg?.templates || typeof cfg.templates !== "object") errs.push("templates 缺失");
      if (errs.length) { console.error("校验失败：" + errs.join("、")); process.exit(1); }
      console.log(`OK：port=${cfg.port} 实例=${cfg.instances.length} 模板=${Object.keys(cfg.templates).length} 池=${Object.keys(cfg.proxyPools ?? {}).length}`);
    } catch (e) { console.error("config.json 解析失败：" + (e as Error).message); process.exit(1); }
    return;
  }
  console.error("用法：config get|set|show|path|validate");
  process.exit(1);
}

async function cmdInstances(args: string[]) {
  const [sub, a, b, c] = args;
  const insts = () => (readConfigFile()?.instances ?? []) as Array<Record<string, unknown>>;
  if (sub === "list") {
    console.log("id\ttemplate\tenabled\tproxies\tname");
    for (const i of insts()) console.log([i.id, i.template, i.enabled ? "on" : "off", ((i.proxies as string[]) ?? []).join(",") || "-", i.name ?? ""].join("\t"));
    return;
  }
  if ((sub === "enable" || sub === "disable") && a) {
    const val = sub === "enable";
    await updateConfigFile((raw) => {
      const t = (raw.instances ?? []).find((x: Record<string, unknown>) => x.id === a);
      if (!t) throw new Error("实例不存在: " + a);
      t.enabled = val;
      return raw;
    });
    console.log(`实例 ${a} 已${val ? "启用" : "禁用"}（热重载生效）`);
    return;
  }
  if (sub === "add" && a && b) {
    const tpls = readConfigFile()?.templates ?? {};
    if (!(a in tpls)) { console.error("模板不存在: " + a + "（先看 templates list）"); process.exit(1); }
    const enable = args.includes("--enable");
    await updateConfigFile((raw) => {
      (raw.instances ??= []).push({ id: b, template: a, name: b, enabled: enable, apiKeys: [], proxies: [] });
      return raw;
    });
    console.log(`实例 ${b} 已加（模板 ${a}${enable ? "，启用" : "，禁用"}），热重载生效`);
    return;
  }
  if (sub === "remove" && a) {
    await updateConfigFile((raw) => {
      raw.instances = (raw.instances ?? []).filter((x: Record<string, unknown>) => x.id !== a);
      return raw;
    });
    console.log(`实例 ${a} 已删（热重载生效）`);
    return;
  }
  console.error("用法：instances list | add <tpl> <id> [--enable] | enable|disable <id> | remove <id>");
  process.exit(1);
}

async function cmdPools(args: string[]) {
  const [sub, name, type, addr] = args;
  const pools = () => (readConfigFile()?.proxyPools ?? {}) as Record<string, Record<string, unknown>>;
  if (sub === "list") {
    // 优先走服务 API：那里能看到 worker 订阅池（config.json 里没有它们）
    try {
      const r = await api<{ pools: Record<string, any> }>("/api/proxy-pools");
      const entries = Object.entries(r.pools ?? {});
      if (entries.length === 0) { console.log("（无代理池）"); return; }
      console.log("name\tkind\texits\tstrategy\tbound");
      for (const [n, v] of entries) {
        console.log([n, v.worker ? "worker" : "手动", v.exits?.length ?? 0, v.strategy ?? "", v.bound ?? 0].join("\t"));
      }
      return;
    } catch {
      // 服务没起：回落到配置文件
    }
    const p = pools();
    if (Object.keys(p).length === 0) { console.log("（无代理池）"); return; }
    console.log("name\tkind\texits\tstrategy\tbound");
    for (const [n, v] of Object.entries(p)) console.log([n, "手动", (v?.exits as unknown[])?.length ?? 0, String(v?.strategy ?? ""), ""].join("\t"));
    return;
  }
  if (sub === "add" && name && type && addr) {
    await updateConfigFile((raw) => { (raw.proxyPools ??= {})[name] = { type, address: addr }; return raw; });
    console.log(`池 ${name} 已加（${type} ${addr}），热重载生效`);
    return;
  }
  if (sub === "remove" && name) {
    await updateConfigFile((raw) => {
      if (!(raw.proxyPools ?? {})[name]) throw new Error("池不存在: " + name);
      delete (raw.proxyPools as Record<string, unknown>)[name];
      return raw;
    });
    console.log(`池 ${name} 已删（热重载生效）`);
    return;
  }
  console.error("用法：pools list | add <name> <type> <addr> | remove <name>");
  process.exit(1);
}

/** mihomo 控制面：status / nodes */
async function cmdMihomo(args: string[]) {
  const [sub, provider] = args;
  if (sub === "status" || !sub) {
    const r = await api<any>("/api/mihomo/status");
    console.log("controller:", r.controller, "| ok:", r.ok);
    console.log("name\tnodes\talive\tupdatedAt");
    for (const p of (r.providers ?? [])) {
      console.log([p.name, p.nodeCount, p.aliveCount, p.updatedAt ?? ""].join("\t"));
    }
    // worker 信息（从 worker-map.json 读，不走 API）
    try {
      const wm = JSON.parse(readFileSync(join(root, "worker-map.json"), "utf8"));
      const byProv: Record<string, number> = {};
      for (const n of wm.nodes ?? []) byProv[n.provider] = (byProv[n.provider] ?? 0) + 1;
      console.log(`\nworker listener: 127.0.0.1:${wm.port} | 用户 ${wm.nodes?.length ?? 0} 个`);
      console.log("worker 池:", Object.entries(byProv).map(([k, v]) => `${k}(${v})`).join(" "));
    } catch { /* 没有 worker-map 就跳过 */ }
    return;
  }
  if (sub === "worker") {
    const [action] = args.slice(1);
    if (action === "sync") {
      const r = await api<any>("/api/mihomo/worker/sync", "POST", {});
      console.log(`worker 已同步：${r.nodes} 节点 / ${r.groups} 组 / ${r.users} 用户 / ${r.rules} 规则`);
      console.log(`端口 ${r.port} · config ${r.configPath} · map ${r.mapPath}`);
      return;
    }
    const r = await api<any>("/api/mihomo/worker");
    console.log(`worker 端口 ${r.port ?? "?"} | 用户 ${r.users} 个`);
    console.log("订阅:", Object.entries(r.providers ?? {}).map(([k, v]) => `${k}(${v})`).join(" "));
    console.log("更新:", r.updatedAt ? new Date(r.updatedAt).toISOString() : "—");
    console.log("map:", r.mapPath);
    return;
  }
  if (sub === "nodes") {
    const r = await api<any>(`/api/mihomo/nodes?alive=1${provider ? `&provider=${encodeURIComponent(provider)}` : ""}`);
    console.log("name\tprovider\ttype\tdelay");
    for (const n of (r.nodes ?? [])) console.log([n.name, n.provider, n.type, n.delay ?? ""].join("\t"));
    return;
  }
  console.error("用法：mihomo status | mihomo nodes [订阅名]");
  process.exit(1);
}

/** 测额度：用实例身份对池内每个出口发真实请求（会消耗上游额度！） */
async function cmdQuota(args: string[]) {
  const [pool, instanceId] = args;
  if (!pool || !instanceId) { console.error("用法：quota <pool> <instanceId>"); process.exit(1); }
  const r = await api<any>("/api/proxy-pool/test-instance", "POST", { pool, instanceId });
  console.log(`池 ${pool} / 实例 ${instanceId}: ${r.usable}/${r.total} 可用`);
  for (const [name, res] of Object.entries<any>(r.results ?? {})) {
    console.log(`  ${res.ok ? "✓" : "✗"} ${name} ${res.status ?? ""} ${res.elapsedMs ? res.elapsedMs + "ms" : ""} ${res.error ?? ""}`.trim());
  }
}

function cmdTemplates() {
  const t = (readConfigFile()?.templates ?? {}) as Record<string, Record<string, unknown>>;
  console.log("template\ttype");
  for (const [name, v] of Object.entries(t)) console.log(`${name}\t${v?.type ?? ""}`);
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

async function cmdStats() {
  const s = await api<unknown>("/api/stats/summary");
  console.log(JSON.stringify(s, null, 2));
}

async function cmdUnban(id: string) {
  if (!id) { console.error("用法：unban <id>"); process.exit(1); }
  const r = await api<unknown>("/api/instance/unban", "POST", { instanceId: id });
  console.log("unban " + id + ": " + JSON.stringify(r));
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
  case "pools": await cmdPools(rest); break;
  case "mihomo": await cmdMihomo(rest); break;
  case "quota": await cmdQuota(rest); break;
  case "templates": cmdTemplates(); break;
  case "settings": await cmdSettings(rest); break;
  case "stats": await cmdStats(); break;
  case "unban": await cmdUnban(rest[0] ?? ""); break;
  case "backup": cmdBackup(); break;
  case "version": console.log(readVersion()); break;
  default: usage(); if (cmd) process.exit(1);
}
