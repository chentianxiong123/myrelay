import { projectRoot } from "./config.ts";
import { getVersion, getCommit } from "./version.ts";

const REPO = "chentianxiong123/myrelay";
const HEAD_URL = `https://api.github.com/repos/${REPO}/commits/main`;

export interface UpgradeInfo {
  /** 本地版本（package.json） */
  version: string;
  /** 本地部署提交（.commit 标记，截 12 位） */
  commit: string;
  /** GitHub main 最新提交 */
  latest: string;
  /** 是否有新版本 */
  updateAvailable: boolean;
  /** 自动检测升级开关（只检测、从不自动升级） */
  autoCheck: boolean;
}

async function githubHeadSha(): Promise<string> {
  try {
    const res = await fetch(HEAD_URL, { headers: { "user-agent": "myrelay" }, signal: AbortSignal.timeout(8000) });
    const j: any = await res.json();
    return String(j?.sha ?? "").slice(0, 12);
  } catch { return ""; }
}

/** 检测升级：比对本地 .commit 与 GitHub main HEAD（仓库无版本 tag，用提交对比）。只读、不改动任何东西。 */
export async function checkUpgrade(autoCheck: boolean): Promise<UpgradeInfo> {
  const version = getVersion();
  const commit = getCommit();
  let latest = commit;
  const sha = await githubHeadSha();
  if (sha) latest = sha;
  return { version, commit, latest, updateAvailable: latest !== commit, autoCheck };
}