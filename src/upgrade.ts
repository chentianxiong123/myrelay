import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, cpSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { projectRoot } from "./config.ts";
import { getVersion, getCommit } from "./version.ts";

const REPO = "chentianxiong123/myrelay";
const HEAD_URL = `https://api.github.com/repos/${REPO}/commits/main`;
const TARBALL_URL = `https://github.com/${REPO}/archive/refs/heads/main.tar.gz`;

export interface UpgradeInfo {
  version: string;
  commit: string;
  latest: string;
  updateAvailable: boolean;
  upgradeEnabled: boolean;
}

async function githubHeadSha(): Promise<string> {
  try {
    const res = await fetch(HEAD_URL, { headers: { "user-agent": "myrelay" }, signal: AbortSignal.timeout(8000) });
    const j: any = await res.json();
    return String(j?.sha ?? "").slice(0, 12);
  } catch { return ""; }
}

/** 检测升级：对比本地 .commit 与 GitHub main 的 HEAD SHA（仓库无版本 tag，用提交对比）。 */
export async function checkUpgrade(upgradeEnabled: boolean): Promise<UpgradeInfo> {
  const version = getVersion();
  const commit = getCommit();
  let latest = commit;
  const sha = await githubHeadSha();
  if (sha) latest = sha;
  return { version, commit, latest, updateAvailable: latest !== commit, upgradeEnabled };
}

/** 执行升级：下载 main.tar.gz → 备份现有源码 → 解包替换（不碰 config.json）→ 重启。 */
export async function doUpgrade(upgradeEnabled: boolean): Promise<{ ok: boolean; note: string }> {
  if (!upgradeEnabled) return { ok: false, note: "升级功能已关闭，请先在设置里打开升级开关" };
  const root = projectRoot();
  const tmp = join(tmpdir(), `myrelay-up-${Date.now()}`);
  const tgz = join(tmp, "main.tar.gz");
  mkdirSync(tmp, { recursive: true });
  try {
    // 1. 下载
    const res = await fetch(TARBALL_URL, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) return { ok: false, note: `下载失败: HTTP ${res.status}` };
    writeFileSync(tgz, new Uint8Array(await res.arrayBuffer()));
    // 2. 解包
    const code = await Bun.spawn(["tar", "xzf", tgz, "-C", tmp]).exited;
    if (code !== 0) return { ok: false, note: "解包失败" };
    const extracted = join(tmp, "myrelay-main");
    if (!existsSync(join(extracted, "src", "index.ts"))) return { ok: false, note: "包内容异常" };
    // 3. 备份现有（logs/upgrade-backup-<ts>/）
    const bak = join(root, "logs", `upgrade-backup-${Date.now()}`);
    mkdirSync(bak, { recursive: true });
    for (const d of ["src", "web", "package.json", "bun.lock", "config.example.json", "tsconfig.json"]) {
      const p = join(root, d);
      if (existsSync(p)) { try { cpSync(p, join(bak, d), { recursive: true }); } catch { /* ignore */ } }
    }
    // 4. 替换（config.json 不在包内，天然保留）
    rmSync(join(root, "src"), { recursive: true, force: true });
    cpSync(join(extracted, "src"), join(root, "src"), { recursive: true });
    rmSync(join(root, "web"), { recursive: true, force: true });
    cpSync(join(extracted, "web"), join(root, "web"), { recursive: true });
    for (const f of ["package.json", "bun.lock", "config.example.json", "tsconfig.json"]) {
      const p = join(extracted, f);
      if (existsSync(p)) writeFileSync(join(root, f), readFileSync(p));
    }
    // 5. 记录新 commit；延迟重启，先让 HTTP 响应发出去
    const sha = await githubHeadSha();
    if (sha) writeFileSync(join(root, ".commit"), sha);
    setTimeout(() => {
      try { Bun.spawn(["supervisorctl", "restart", "myrelay"], { stdout: "ignore", stderr: "ignore" }); } catch { /* ignore */ }
    }, 800);
    return { ok: true, note: "升级完成，服务重启中" };
  } catch (e) {
    return { ok: false, note: `升级失败: ${String(e).slice(0, 120)}` };
  } finally {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}