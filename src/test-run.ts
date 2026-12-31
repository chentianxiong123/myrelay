/**
 * 面板「测试示例」/ 每日任务的公共执行逻辑（原先是 routes/panel.ts 里的私有函数）。
 *
 * 抽出来的原因：一键测试（HTTP）和每日任务（定时器）要走**同一套**执行与解析逻辑，
 * 否则两边迟早出现「面板测得通、定时任务却判失败」这种漂移。
 */

import { runSilent } from "./monitor.ts";
import { parseRetryAfterMs } from "./provider.ts";
import type { Router } from "./router.ts";
import type { InstanceConfig } from "./config.ts";

export async function runWithConcurrency<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  const n = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: n }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await task(item);
    }
  });
  await Promise.all(workers);
}

/** 「测试示例」选哪个模型：显式指定优先，否则模板清单里第一个未被禁用的 */
export function pickTestModel(tpl: any, inst: any, wanted?: string): string {
  if (wanted) return String(wanted);
  const disabled: string[] = inst.disabledModels ?? [];
  const models: string[] = (tpl?.models ?? []).filter((m: string) => !disabled.includes(m));
  return models[0] ?? "";
}

/**
 * 面板「测试示例」：走真实转发链路跑一次对话，但**不记统计、不触发冷却**。
 * 单实例测试与批量测试共用这一份解析逻辑（SSE / JSON 上游都得能吐正文）。
 */
export async function runChatTest(
  router: import("./router.ts").Router,
  tpl: any,
  inst: import("./config.ts").InstanceConfig,
  model: string,
  prompt: string,
  maxTokens: number,
  opts?: { forceExit?: string },
): Promise<{ ok: boolean; status: number; elapsedMs: number; model: string; content: string; error: string; transport?: boolean; exitName?: string; retryAfterMs?: number }> {
  // 只剥离「模板名前缀」（如 opencodezen/xxx），不能盲剥第一段：NVIDIA/OpenRouter
  // 等模型的完整 ID 自带 vendor 前缀（minimaxai/...、nvidia/...），剥掉会 404。
  const rawModel = String(model ?? "");
  const tplPrefix = `${inst.template}/`;
  const bare = rawModel.startsWith(tplPrefix) ? rawModel.slice(tplPrefix.length) : rawModel;
  const full = `${inst.template}/${bare}`;
  if (!bare) return { ok: false, status: 0, elapsedMs: 0, model: full, content: "", error: "没有可测的模型（模板模型清单为空）", transport: false };
  const resolved = { template: tpl, instance: inst, model: bare, publicId: full };
  const t0 = performance.now();
  // 单个实例最多等 60s：挂死的上游不能把整批「一键测试示例」拖成永远在测
  const TIMEOUT_MS = 60000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let result: any;
    result = await runSilent(async () => Promise.race([
      router.chat(resolved as any, {
        model: bare,
        messages: [{ role: "user", content: prompt }],
        max_tokens: maxTokens,
        stream: false,
      } as any, undefined, undefined, { silent: true, forceExit: opts?.forceExit }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`超时（${TIMEOUT_MS / 1000}s）`)), TIMEOUT_MS);
      }),
    ]));
    const elapsedMs = Math.round(performance.now() - t0);
    let text = "";
    if (result.body) {
      try { text = await new Response(result.body).text(); } catch { text = ""; }
    }
    let content = "";
    let error = "";
    // 传输失败时 body 为空，真实错误在 result.errorText（以前丢成空串）
    if (!text && result.errorText) error = String(result.errorText).slice(0, 500);
    // 有些上游忽略 stream:false，仍返回 SSE —— 逐 data: 行解析，拼出正文
    if (text.includes("data:")) {
      for (const line of text.split("\n")) {
        const t = line.trim();
        if (!t.startsWith("data:")) continue;
        const raw = t.slice(5).trim();
        if (raw === "[DONE]") break;
        try {
          const d = JSON.parse(raw);
          if (d.error) { error = typeof d.error === "string" ? d.error : (d.error.message ?? JSON.stringify(d.error)); continue; }
          const piece = d.choices?.[0]?.delta?.content ?? d.choices?.[0]?.message?.content ?? d.choices?.[0]?.text ?? "";
          if (piece) content += piece;
        } catch { /* 非 JSON data 行忽略 */ }
      }
    } else {
      try {
        const data = JSON.parse(text);
        if (data.error) error = typeof data.error === "string" ? data.error : (data.error.message ?? JSON.stringify(data.error));
        else content = data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? text;
      } catch { content = text; }
    }
    return { ok: result.status === 200 && !error, status: result.status, elapsedMs, model: full, content: String(content).slice(0, 4000), error: String(error).slice(0, 1000), transport: result.transport === true, exitName: result.exitName, retryAfterMs: parseRetryAfterMs(result.headers) };
  } catch (e) {
    return { ok: false, status: 0, elapsedMs: Math.round(performance.now() - t0), model: full, content: "", error: String(e).slice(0, 300), transport: true, exitName: opts?.forceExit, retryAfterMs: undefined };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 把一批「失败结果」喂给**现有的失败冷却机制**（gateway.fail → 冷却规则链）。
 *
 * 为什么这么做：冷却规则链（config.cooldownRules）本来就是为真实请求失败写的，
 * 例如「opencodezen 429 → 冻结 24 小时」。以前面板的一键测试是 silent 的，
 * 既不记统计也不触发冷却 —— 于是测试测出 429，实例照样留在池子里继续被打。
 * 这里只做一件事：把测试结果按真实失败处理，时长/策略全部由**你的冷却规则**决定。
 */
export function applyTestOutcomes(
  router: { gateway: any },
  cfg: { instances: any[]; templates: any; proxyPools?: Record<string, any>; exits?: Record<string, any> },
  results: Array<{ id: string; ok: boolean; status: number; error?: string; exitName?: string; transport?: boolean; retryAfterMs?: number }>,
): void {
  const gw = router.gateway;
  for (const r of results) {
    const inst = cfg.instances?.find((i: any) => i.id === r.id);
    const isPoolBound = !!(inst && inst.proxyPool && cfg.proxyPools?.[inst.proxyPool]);
    if (isPoolBound) {
      // 绑池实例：归因下沉到 (实例,出口) / 出口；没有出口（池全筛空）不冷却实例
      if (!r.exitName) continue;
      if (r.ok) {
        gw.ok(r.id);
        gw.exitOk(r.exitName);
        gw.pairOk(r.id, r.exitName);
      } else if (r.transport || Number(r.status) === 0) {
        gw.exitFail(r.exitName);
      } else {
        gw.pairFail(r.id, r.exitName, Number(r.status) || 0, cfg.instances, cfg.templates, r.error, undefined, r.retryAfterMs);
      }
      continue;
    }
    if (r.ok) gw.ok(r.id);
    else gw.fail(undefined, r.id, Number(r.status) || 0, cfg.instances, cfg.templates, r.error, r.retryAfterMs);
  }
}

