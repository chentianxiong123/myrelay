#!/usr/bin/env bun
/**
 * 空 catch 检查。
 *
 * 规则：**空的 catch 必须带注释说明为什么可以忽略。**
 *
 *   try { ctrl.close(); } catch { /* 流已结束，关闭失败无影响 *\/ }   ✅
 *   try { ctrl.close(); } catch {}                                    ❌
 *
 * 为什么不用 eslint：仓库没有 lint 依赖，也不打算为一条规则引一整个生态。
 * 这里只做「括号配对找空 catch 体」一件事，40 行，零依赖。
 *
 * 为什么值得管：config.json 少一个逗号时，原来的 `catch { return {} }` 会把
 * 事故变成「热重载成功，0 实例」，服务照常接请求、全部 503、日志里一行看着
 * 完全正常的 config_reload。错误被吞在离事故现场最远的地方，排查时无从下手。
 * 允许「有意忽略」，但不允许「默默忽略」。
 *
 * 用法：
 *   bun run scripts/lint-empty-catch.ts            # 检查 src/
 *   bun run scripts/lint-empty-catch.ts src test   # 指定目录
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** 去掉注释，只留下「真的执行了什么」——用来判断 catch 体是否为空 */
function stripComments(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s[i] === "/" && s[i + 1] === "*") {
      const j = s.indexOf("*/", i + 2);
      i = j < 0 ? s.length : j + 2;
    } else if (s[i] === "/" && s[i + 1] === "/") {
      const j = s.indexOf("\n", i);
      i = j < 0 ? s.length : j;
    } else {
      out += s[i++];
    }
  }
  return out;
}

/** 从 { 开始找配对的 }，跳过字符串字面量 */
function matchBrace(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      i++;
      while (i < s.length) {
        if (s[i] === "\\") { i += 2; continue; }
        if (s[i] === q) break;
        i++;
      }
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export interface EmptyCatch {
  file: string;
  line: number;
  /** catch 体里原本有没有注释（有注释 = 已说明原因，合规） */
  annotated: boolean;
}

/** 扫一个目录下的所有 .ts，返回空的 catch（含没注释的与非空的区分交给调用方） */
export function findEmptyCatches(dirs: string[]): EmptyCatch[] {
  const found: EmptyCatch[] = [];
  for (const dir of dirs) {
    const files = statSync(dir).isDirectory() ? walk(dir) : [dir];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      const re = /\bcatch\b/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) {
        let i = m.index + 5;
        while (i < src.length && /\s/.test(src[i])) i++;
        // catch (e) { ... }
        if (src[i] === "(") {
          let depth = 0;
          for (; i < src.length; i++) {
            if (src[i] === "(") depth++;
            else if (src[i] === ")") { depth--; if (depth === 0) { i++; break; } }
          }
          while (i < src.length && /\s/.test(src[i])) i++;
        }
        if (src[i] !== "{") continue;      // catch 后面不是块（理论上不存在）
        const end = matchBrace(src, i);
        if (end < 0) continue;
        const body = src.slice(i + 1, end);
        if (stripComments(body).trim() !== "") continue;   // 有逻辑 → 不算空
        found.push({
          file,
          line: src.slice(0, m.index).split("\n").length,
          annotated: /\/[*/]/.test(body),
        });
      }
    }
  }
  return found;
}

if (import.meta.main) {
  const dirs = process.argv.slice(2);
  const targets = dirs.length ? dirs : ["src"];
  const all = findEmptyCatches(targets);
  const bad = all.filter(e => !e.annotated);

  if (bad.length) {
    console.error(`\n✗ ${bad.length} 个空 catch 没说明原因（共 ${all.length} 个空 catch，其中 ${all.length - bad.length} 个已注释）：\n`);
    for (const e of bad) console.error(`  ${e.file}:${e.line}`);
    console.error(`\n空的 catch 必须写清楚为什么可以忽略，例如：`);
    console.error(`  } catch { /* 客户端已断开，写不进去 */ }\n`);
    process.exit(1);
  }
  console.log(`✓ 空 catch 全部有注释（${all.length} 个）`);
}
