import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAllExitMeta, getExitMeta, recordExitTest, forgetExit, flushExitMeta, setExitMetaFile } from "../src/exit-meta.ts";

/**
 * 出口的「物理事实」缓存：IP 与连续可用起点。
 * 出口的诉求是稳定 IP，所以测到的 IP 要落盘，页面才能显示。
 */

let dir: string | null = null;
function useTempFile() {
  dir = mkdtempSync(join(tmpdir(), "myrelay-exit-meta-"));
  const p = join(dir, "exit-meta.json");
  setExitMetaFile(p);
  return p;
}

afterEach(() => {
  setExitMetaFile(null);
  if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } dir = null; }
});

describe("exit-meta", () => {
  it("测试成功记录 IP 与连续可用起点", () => {
    useTempFile();
    recordExitTest("香港01", true, "1.2.3.4");
    const m = getExitMeta("香港01");
    expect(m?.ip).toBe("1.2.3.4");
    expect(typeof m?.okSince).toBe("number");
    expect(m?.lastFailAt).toBeUndefined();
  });

  it("失败清掉连续可用起点并记失败时间", () => {
    useTempFile();
    recordExitTest("香港01", true, "1.2.3.4");
    recordExitTest("香港01", false);
    const m = getExitMeta("香港01");
    expect(m?.okSince).toBeUndefined();
    expect(typeof m?.lastFailAt).toBe("number");
    expect(m?.ip).toBe("1.2.3.4");
  });

  it("落盘后重新读出来还在", () => {
    const p = useTempFile();
    recordExitTest("香港01", true, "1.2.3.4");
    flushExitMeta();
    const raw = JSON.parse(readFileSync(p, "utf8"));
    expect(raw["香港01"].ip).toBe("1.2.3.4");
    setExitMetaFile(p);
    expect(getAllExitMeta()["香港01"].ip).toBe("1.2.3.4");
  });

  it("删除出口时清掉缓存", () => {
    useTempFile();
    recordExitTest("香港01", true, "1.2.3.4");
    forgetExit("香港01");
    expect(getExitMeta("香港01")).toBeNull();
  });
});
