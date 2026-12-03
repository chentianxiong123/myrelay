import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./config.ts";

/** 版本号：来自 package.json（如 0.1.0） */
export function getVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(projectRoot(), "package.json"), "utf8"));
    return String(pkg.version ?? "0.0.0");
  } catch { return "0.0.0"; }
}

/** 当前部署提交：读取 projectRoot/.commit（部署时写入）；无则 unknown */
export function getCommit(): string {
  try {
    const p = join(projectRoot(), ".commit");
    return existsSync(p) ? readFileSync(p, "utf8").trim().slice(0, 12) : "unknown";
  } catch { return "unknown"; }
}