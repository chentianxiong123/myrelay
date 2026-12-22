import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadJsonAt, ConfigParseError, assertInstancesSurvived, assertStartupSane } from "../src/config.ts";
import { findEmptyCatches } from "../scripts/lint-empty-catch.ts";

/**
 * config.json 读失败必须**炸**，不能兜底成空对象。
 *
 * 事故原型（真实踩过）：config.json 少一个逗号 → loadJson 的 `catch { return {} }`
 * 拿到 `{}` → loadConfig 得到 0 实例 0 模板 → reloadRuntime 不抛异常 →
 * 空配置被当成合法配置替换掉 liveCfg → 服务照常接请求但全部 503，
 * 日志里只有一行看起来完全正常的 `config_reload instances=0 templates=0`。
 *
 * 那个 catch 永远不会触发，因为它旁边根本没人抛异常。
 */
describe("loadJsonAt：区分「文件不存在」与「文件坏了」", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "myrelay-cfgparse-"));
  });

  afterEach(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败无所谓 */ }
  });

  it("文件不存在 → 用 fallback（首次运行没有 config.json 是正常的）", () => {
    const p = join(dir, "nope.json");
    expect(loadJsonAt(p, { a: 1 })).toEqual({ a: 1 });
  });

  it("文件存在且合法 → 返回解析结果", () => {
    const p = join(dir, "ok.json");
    writeFileSync(p, JSON.stringify({ port: 8787, instances: [{ id: "a" }] }));
    expect(loadJsonAt(p, {} as any)).toEqual({ port: 8787, instances: [{ id: "a" }] });
  });

  it("尾逗号 → 抛 ConfigParseError（不是返回 {}）", () => {
    const p = join(dir, "broken.json");
    writeFileSync(p, '{ "port": 8787, "instances": [ {"id":"a"}, ] }');
    expect(() => loadJsonAt(p, {} as any)).toThrow(ConfigParseError);
  });

  it("空文件 → 抛 ConfigParseError", () => {
    const p = join(dir, "empty.json");
    writeFileSync(p, "");
    expect(() => loadJsonAt(p, {} as any)).toThrow(ConfigParseError);
  });

  it("错误信息里带路径和原因（面板/日志要能直接看懂）", () => {
    const p = join(dir, "broken.json");
    writeFileSync(p, "{ nope }");
    let err: any;
    try { loadJsonAt(p, {} as any); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ConfigParseError);
    expect(err.path).toBe(p);
    expect(err.reason).toContain("JSON 语法错误");
    expect(String(err.message)).toContain(p);
  });

  it("路径是个目录（非 ENOENT 的读失败）→ 也抛，不当成「文件不存在」", () => {
    const p = join(dir, "subdir");
    mkdirSync(p);
    expect(() => loadJsonAt(p, {} as any)).toThrow(ConfigParseError);
  });
});

/**
 * 热重载护栏：解析出 0 实例时拒绝替换。
 *
 * 「合法的全删实例」不存在 —— 停用只是 enabled=false，条目还在文件里。
 */
describe("assertInstancesSurvived：0 实例的护栏", () => {
  it("旧配置有实例、新配置 0 个 → 抛错拒绝替换", () => {
    expect(() => assertInstancesSurvived(106, { instances: [] })).toThrow(/拒绝热替换/);
  });

  it("旧配置有实例、新配置少了一些但非 0 → 放行", () => {
    expect(() => assertInstancesSurvived(106, { instances: [{ id: "a" }] })).not.toThrow();
  });

  it("首次启动（旧配置也是 0）→ 放行，不算事故", () => {
    expect(() => assertInstancesSurvived(0, { instances: [] })).not.toThrow();
  });

  it("next 里根本没有 instances 字段 → 按 0 处理，旧的非 0 就拦下", () => {
    expect(() => assertInstancesSurvived(5, {})).toThrow(/拒绝热替换/);
  });
});

/**
 * 启动期体检：坏就抛、空就抛。
 *
 * 关键区别是「config.json 在不在」：
 *   - 不存在 = 首次运行，0 实例正常（面板里加）
 *   - 存在但 0 实例 = 事故（停用只是 enabled=false，条目还在文件里）
 *
 * 以前这两种情况都是「静默用默认值起来」，于是服务对外全 503，
 * 日志里只有一行看起来正常的 `config_reload instances=0`。
 */
describe("assertStartupSane：起不来就别起来", () => {
  it("config.json 存在但 0 实例 → 拒绝启动", () => {
    expect(() => assertStartupSane(true, { instances: [] })).toThrow(/0 个实例/);
  });

  it("config.json 不存在 → 首次运行，0 实例放行", () => {
    expect(() => assertStartupSane(false, { instances: [] })).not.toThrow();
  });

  it("config.json 存在且有实例 → 放行", () => {
    expect(() => assertStartupSane(true, { instances: [{ id: "a" }] })).not.toThrow();
  });

  it("config.json 存在但连 instances 字段都没有 → 按 0 实例拒绝", () => {
    expect(() => assertStartupSane(true, {})).toThrow(/0 个实例/);
  });

  it("报错信息指向 config.json，能直接照着改", () => {
    let err: any;
    try { assertStartupSane(true, { instances: [] }); } catch (e) { err = e; }
    expect(String(err?.message)).toContain("config.json");
    expect(String(err?.message)).toContain("0 个实例");
  });
});

/**
 * 空 catch 检查脚本本身。
 *
 * 规则：空的 catch 必须带注释说明为什么可以忽略。
 * 允许「有意忽略」，不允许「默默忽略」。
 */
describe("scripts/lint-empty-catch.ts：空 catch 必须写原因", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "myrelay-lint-"));
  });

  afterEach(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败无所谓 */ }
  });

  it("抓到没有注释的空 catch", () => {
    const p = join(dir, "a.ts");
    writeFileSync(p, 'try { ctrl.close(); } catch {}\n');
    const found = findEmptyCatches([p]);
    expect(found.length).toBe(1);
    expect(found[0].annotated).toBe(false);
    expect(found[0].line).toBe(1);
  });

  it("带注释的空 catch 视为合规", () => {
    const p = join(dir, "b.ts");
    writeFileSync(p, 'try { ctrl.close(); } catch { /* 流已结束，关闭失败无影响 */ }\n');
    const found = findEmptyCatches([p]);
    expect(found.length).toBe(1);
    expect(found[0].annotated).toBe(true);
  });

  it("有逻辑的 catch 不算空（哪怕只有一行）", () => {
    const p = join(dir, "c.ts");
    writeFileSync(p, 'try { x(); } catch (e) { log(e); }\n');
    expect(findEmptyCatches([p])).toEqual([]);
  });

  it("catch 体里只有注释 + 换行也算空，但算「已注释」", () => {
    const p = join(dir, "d.ts");
    writeFileSync(p, 'try { x(); } catch {\n  // 网络错误 → 换下一个域\n}\n');
    const found = findEmptyCatches([p]);
    expect(found.length).toBe(1);
    expect(found[0].annotated).toBe(true);
  });

  it("字符串字面量里的花括号不会把配对搞乱", () => {
    const p = join(dir, "e.ts");
    writeFileSync(p, 'try { f("{ not a brace }"); } catch {}\n');
    const found = findEmptyCatches([p]);
    expect(found.length).toBe(1);
    expect(found[0].annotated).toBe(false);
  });

  it("真实 src/ 目录：0 个未注释的空 catch（回归护栏）", () => {
    const bad = findEmptyCatches(["src"]).filter(e => !e.annotated);
    expect(bad.map(e => `${e.file}:${e.line}`)).toEqual([]);
  });
});
