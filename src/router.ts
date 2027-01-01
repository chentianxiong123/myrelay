import { parseRetryAfterMs, type ChatResult, type Template } from "./provider.ts";
import type { AppConfig, InstanceConfig } from "./config.ts";
import { isLocalProxy } from "./config.ts";
import { Gateway, type StickyEntry } from "./gateway.ts";
import { logRequest, logSystem } from "./monitor.ts";
import { OpencodeZenTemplate } from "./providers/opencodezen.ts";
import { OpenAITemplate } from "./providers/openai.ts";
import { CloudflareTemplate } from "./providers/cloudflare.ts";
import { CodeBuddyTemplate } from "./providers/codebuddy.ts";
import { QoderTemplate } from "./providers/qoder.ts";
import { AnthropicTemplate } from "./providers/anthropic.ts";
import { CodexTemplate } from "./providers/codex.ts";
import { TraeTemplate } from "./providers/trae.ts";
import { CursorTemplate } from "./providers/cursor.ts";
import { DuMateTemplate } from "./providers/dumate.ts";
import { FreepiTemplate } from "./providers/freepi.ts";
import { DevecoTemplate } from "./providers/deveco.ts";
import { FreebuffTemplate } from "./providers/freebuff.ts";
import { FreecodeTemplate } from "./providers/freecode.ts";
import { CopilotTemplate } from "./providers/copilot.ts";

export interface Resolved {
  template: Template;
  instance: InstanceConfig;
  /** 本次实际使用的 key（从账号池选出；空 = Bearer public） */
  apiKey?: string;
  /** 本次实际使用的代理（从代理池选出；空 = 直连） */
  proxy?: string;
  model: string;
  publicId: string;
  /**
   * 黏性 pin 键 = 会话 + 模型。
   *
   * 只按会话做键时，一个会话在模型 A/B 之间切换会互相覆盖 pin：
   * A 的 pin 指向实例 X，切到 B 时 X 不在 B 的池里 → 重选并覆盖成 Y，
   * 切回 A 时 Y 又不在 A 的池里 → 再覆盖回 Z。**每切一次抖一次。**
   *
   * 由 pick() 写入，chat() 失败时用同一个键标记 pin failed，两处不会拼不一致。
   */
  pinKey?: string;
}

/**
 * 选路结果。**区分两种失败**：
 *   - `unknown_model`      —— 模型不在配置里，是客户端错误 → 404
 *   - `no_healthy_instance` —— 模型存在但实例全在冷却/被隔离 → 本地资源耗尽 → 503
 *
 * 以前两者都返回 `null`，上层统一报 404「unknown model」，
 * 把「所有实例都在冷却」伪装成「模型不存在」，排查时完全看不出真相。
 */
export type PickResult =
  | { ok: true; resolved: Resolved }
  | { ok: false; reason: "unknown_model" }
  | { ok: false; reason: "no_healthy_instance" };

/** 按 type 创建模板实现。加新供应商就在这里加一行。 */
function makeTemplate(type: string, cfg: any): Template {
  if (type === "opencodezen" || type === "zen") return new OpencodeZenTemplate(cfg);
  if (type === "openai") return new OpenAITemplate(cfg);
  if (type === "cloudflare") return new CloudflareTemplate(cfg);
  if (type === "codebuddy" || type === "workbuddy") return new CodeBuddyTemplate(cfg);
  if (type === "qoder") return new QoderTemplate(cfg);
  if (type === "anthropic") return new AnthropicTemplate(cfg);
  if (type === "codex") return new CodexTemplate(cfg);
  if (type === "trae") return new TraeTemplate(cfg);
  if (type === "cursor") return new CursorTemplate(cfg);
  if (type === "dumate") return new DuMateTemplate(cfg);
  if (type === "freepi") return new FreepiTemplate(cfg);
  if (type === "deveco") return new DevecoTemplate(cfg);
  if (type === "freebuff") return new FreebuffTemplate(cfg);
  if (type === "freecode") return new FreecodeTemplate(cfg);
  if (type === "copilot") return new CopilotTemplate(cfg);
  throw new Error(`unknown template type: ${type}`);
}

/** 错误文本最多取这么多字节（关键词匹配够用，也避免把大 body 全读进内存） */
const ERROR_TEXT_LIMIT = 2048;

/**
 * 从失败响应里取出错误文本（供冷却规则链按关键词匹配）。
 * 用 tee() 分流：一路读文本，一路留在 result.body 里原样透传给客户端 —— 不丢数据。
 * provider 层已填好 errorText（fetch 异常等无 body 的情况）时直接用。
 */
async function extractErrorText(result: ChatResult): Promise<string | undefined> {
  if (result.errorText) return result.errorText;
  if (!result.body) return undefined;
  try {
    const [probe, passthrough] = result.body.tee();
    result.body = passthrough;
    const reader = probe.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < ERROR_TEXT_LIMIT) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        size += value.byteLength;
      }
    }
    await reader.cancel().catch(() => {});
    const text = new TextDecoder().decode(concatBytes(chunks)).trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

/** 拼接 Uint8Array 片段 */
function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/**
 * 路由：模型 → 模板 → Gateway 选一个健康实例。
 * 网关自身只管 黏性 / 健康 / 选路，不管模型管理。
 */
export class Router {
  readonly templates = new Map<string, Template>();
  readonly gateway: Gateway;
  readonly cfg: AppConfig;

  constructor(cfg: AppConfig, seedSticky?: Map<string, StickyEntry>, onBan?: (instanceId: string, ruleName: string) => void, onCooldown?: (instanceId: string, ruleName: string, cooldownMs: number) => void, seedHealth?: Record<string, { cooldownUntil: number; fails: number; banned?: boolean; banRule?: string }>, seedPool?: { exitHealth?: Record<string, { cooldownUntil: number; fails: number }>; pairHealth?: Record<string, { cooldownUntil: number; fails: number }>; quotaStats?: Record<string, { lastStatus?: number; lastTestAt?: number; lastOkAt?: number; retryAfterMs?: number }> }) {
    this.cfg = cfg;
    for (const [name, tcfg] of Object.entries(cfg.templates)) {
      this.templates.set(name, makeTemplate(tcfg.type, tcfg));
    }
    this.gateway = new Gateway(cfg.strategy, cfg.cooldownMs, cfg.sticky, seedSticky, cfg.quotaCooldownMs, cfg.cooldownStrategy, cfg.cooldownMaxMs, cfg.cooldownRules ?? [], onBan, onCooldown, seedHealth, seedPool);
    if (Number.isFinite(Number(cfg.exitCooldownMs)) && Number(cfg.exitCooldownMs) > 0) {
      this.gateway.exitCooldownMs = Math.floor(Number(cfg.exitCooldownMs));
    }
  }

  /** 模型名 → 它属于哪个模板（支持 template/model 前缀；模型名本身可能含 /） */
  private templateFor(model: string): { tpl: Template; name: string; bare: string } | null {
    // 1) 显式模板前缀：逐个试已知模板名（长的优先，避免前缀歧义）
    const names = [...this.templates.keys()].sort((a, b) => b.length - a.length);
    for (const n of names) {
      if (model.startsWith(n + "/")) {
        const tpl = this.templates.get(n)!;
        return { tpl, name: n, bare: model.slice(n.length + 1) };
      }
    }
    // 2) 裸名：遍历所有模板，谁声明了这个模型
    for (const [n, tpl] of this.templates) {
      if (tpl.models().includes(model)) return { tpl, name: n, bare: model };
    }
    // 3) 到此为止：没声明就是没有。
    // 以前这里会「兜底默认模板」，把任意未知模型名丢给 cfg.default 的实例 ——
    // 结果是模型名写错（或已下线）时请求被转发到一个根本服务不了它的上游，
    // 错误表现为上游的 400/404，本地完全看不出「这个名字压根不存在」。
    return null;
  }

  /** 为一个会话选一个实例（Gateway 的黏性/健康在此生效） */
  pick(model: string, session: string): PickResult {
    const found = this.templateFor(model);
    if (!found) return { ok: false, reason: "unknown_model" };
    // 模型颗粒度在实例级：只在该模型未被此实例禁用的实例中选（9router disabledModels）
    const instances = this.cfg.instances.filter(i => {
      if (i.template !== found.name) return false;
      if (i.enabled !== true) return false;
      return !(i.disabledModels ?? []).includes(found.bare);
    });
    // 键用「模板名/裸模型名」而不是原始入参：裸名 m1 和 alpha/m1 解析到同一个模型，
    // 应该共用同一个 pin，否则同一段对话会因为写法不同而分裂成两个会话。
    const pinKey = `${session}\u0000${found.name}/${found.bare}`;
    const instance = this.gateway.select(pinKey, instances);
    if (!instance) return { ok: false, reason: "no_healthy_instance" };
    return {
      ok: true,
      resolved: { template: found.tpl, instance, model: found.bare, publicId: model, pinKey },
    };
  }

  /**
   * 内部通道选路：**不参与黏性**（不读 pin、不写 pin），只做加权轮询。
   * 给 /internal/* 用 —— 测试请求不影响真实会话的黏性，也不污染统计口径。
   */
  pickInternal(model: string): PickResult {
    const found = this.templateFor(model);
    if (!found) return { ok: false, reason: "unknown_model" };
    const instances = this.cfg.instances.filter(i => {
      if (i.template !== found.name) return false;
      if (i.enabled !== true) return false;
      return !(i.disabledModels ?? []).includes(found.bare);
    });
    const instance = this.gateway.selectRoundRobin(instances);
    if (!instance) return { ok: false, reason: "no_healthy_instance" };
    return { ok: true, resolved: { template: found.tpl, instance, model: found.bare, publicId: model } };
  }

  /** 解析实例的出口绑定：单出口 / 池 / 直连（兼容旧配置的 proxyPool 指向出口名） */
  private egressOf(inst: InstanceConfig): { kind: "direct" | "exit" | "pool" | "missing"; exitName?: string; poolName?: string; proxy?: string; noProxy?: string } {
    const cfg = this.cfg;
    if (inst.exit) {
      const ex = cfg.exits[inst.exit];
      if (!ex && inst.exit !== "ech" && inst.exit !== "ECH") {
        // 绑定的出口已不存在：绝不回落直连（会泄真实 IP）
        return { kind: "missing", exitName: inst.exit, noProxy: inst.noProxy };
      }
      return { kind: "exit", exitName: inst.exit, proxy: this.exitProxyOf(inst.exit), noProxy: ex?.noProxy || inst.noProxy };
    }
    const name = inst.proxyPool;
    if (name && name !== "__none__") {
      if (name === "ech" && !cfg.exits[name]) return { kind: "exit", exitName: "ech", proxy: "ECH", noProxy: inst.noProxy };
      if (cfg.proxyPools[name] && cfg.exits[name] === undefined) {
        return { kind: "pool", poolName: name, noProxy: cfg.proxyPools[name].noProxy || inst.noProxy };
      }
      if (cfg.exits[name]) return { kind: "exit", exitName: name, proxy: this.exitProxyOf(name), noProxy: cfg.exits[name].noProxy || inst.noProxy };
      // 绑定了池名，但池和出口都不存在：同样不能回落直连
      return { kind: "pool", poolName: name, noProxy: inst.noProxy };
    }
    // 旧内联字段：proxies[] / proxy
    if (inst.proxies && inst.proxies.length) return { kind: "direct", proxy: inst.proxies[0], noProxy: inst.noProxy };
    if (inst.proxy) return { kind: "direct", proxy: inst.proxy, noProxy: inst.noProxy };
    return { kind: "direct", proxy: "", noProxy: inst.noProxy };
  }

  /** 出口名 → 传给模板的 proxy 字符串（本机/直连 → 空串） */
  private exitProxyOf(name: string | undefined): string {
    if (!name) return "";
    const ex = this.cfg.exits[name];
    if (!ex) {
      if (name === "ech" || name === "ECH") return "ECH";
      return name;
    }
    if (isLocalProxy(ex.url)) return "";
    return ex.url;
  }

  /** 无可用出口 / 出口缺失：返回 503，且不冷却实例（配置或池状态问题，不是上游失败） */
  private noEgress(
    status: number,
    type: string,
    msg: string,
    resolved: Resolved,
    inst: InstanceConfig,
    opts?: { silent?: boolean; path?: string },
    session?: string,
    body?: Record<string, unknown>,
  ): ChatResult {
    const res: ChatResult = {
      status,
      body: new Response(JSON.stringify({ error: { message: msg, type } }), {
        status, headers: { "content-type": "application/json" },
      }).body,
      headers: { "content-type": "application/json" },
      errorText: msg,
    };
    if (!opts?.silent) logRequest(status, resolved.model, inst.id, 0, inst.template, session, msg, body, opts?.path);
    return res;
  }

  private async callInstance(
    resolved: Resolved,
    body: Record<string, unknown>,
    headers: Record<string, string> | undefined,
    instOverride: Partial<InstanceConfig>,
  ): Promise<ChatResult> {
    const inst: InstanceConfig = { ...resolved.instance, ...instOverride };
    try {
      return await resolved.template.chat(resolved.model, body, headers, inst);
    } catch (e) {
      return { status: 502, body: null, errorText: String(e).slice(0, 300), transport: true };
    }
  }

  /** 实际转发；失败时按绑定类型归因（单出口/直连 → 实例；绑池 → 实例×出口 / 出口） */
  async chat(resolved: Resolved, body: Record<string, unknown>, headers?: Record<string, string>, session?: string, opts?: { silent?: boolean; path?: string; forceExit?: string }): Promise<ChatResult> {
    const inst = resolved.instance;
    const keys = inst.apiKeys ?? (inst.apiKey ? [inst.apiKey] : []);
    const apiKey = this.gateway.pickKey(inst.id, keys);
    const egress = this.egressOf(inst);
    const forceExit = opts?.forceExit;

    if (egress.kind === "missing") {
      return this.noEgress(503, "exit_not_found", `exit ${egress.exitName ?? ""} not found for instance ${inst.id}`, resolved, inst, opts, session, body);
    }
    if (forceExit && !this.cfg.exits[forceExit] && forceExit !== "ech" && forceExit !== "ECH") {
      return this.noEgress(503, "exit_not_found", `exit ${forceExit} not found for instance ${inst.id}`, resolved, inst, opts, session, body);
    }

    // 绑池（或强制指定池内出口做内部测试）：在可用出口间挑选 + 传输失败同请求重试
    if (egress.kind === "pool" && egress.poolName) {
      const pool = this.cfg.proxyPools[egress.poolName];
      if (!pool) return this.noEgress(503, "pool_not_found", `pool ${egress.poolName} not found for instance ${inst.id}`, resolved, inst, opts, session, body);
      if (forceExit) {
        const ex = this.cfg.exits[forceExit];
        const proxy = this.exitProxyOf(forceExit);
        const r = await this.callInstance(resolved, body, headers, {
          apiKey, proxy, noProxy: pool.noProxy || ex?.noProxy || inst.noProxy,
        });
        r.exitName = forceExit;
        return r;
      }
      return this.chatViaPool(resolved, egress.poolName, pool, body, headers, session, opts, apiKey, egress.noProxy);
    }

    // 单出口 / 直连 / ECH
    const proxy = forceExit ? this.exitProxyOf(forceExit) : (egress.proxy ?? "");
    if (proxy === "ECH") {
      const inst2: InstanceConfig = { ...inst, apiKey, proxy: "ECH" };
      const t0 = performance.now();
      let result: ChatResult;
      try {
        result = await resolved.template.chat(resolved.model, body, headers, inst2);
      } catch (e) {
        logSystem("ech_error", `instance=${inst.id} error=${String(e).slice(0, 200)}`, "debug");
        throw e;
      }
      const ms = Math.round(performance.now() - t0);
      if (!opts?.silent) {
        const errText = result.status === 200 ? undefined : await extractErrorText(result);
        logRequest(result.status, resolved.model, inst.id, ms, inst.template, session, errText, body, opts?.path);
        if (result.status === 200) this.gateway.ok(inst.id);
        else this.gateway.fail(resolved.pinKey, inst.id, result.status, this.cfg?.instances, this.cfg?.templates, errText, parseRetryAfterMs(result.headers));
      }
      return result;
    }

    const inst2: InstanceConfig = { ...inst, apiKey, proxy, noProxy: egress.noProxy ?? inst.noProxy };
    const t0 = performance.now();
    const result = await this.callInstance(resolved, body, headers, inst2);
    if (egress.kind === "exit" && egress.exitName) result.exitName = egress.exitName;
    const ms = Math.round(performance.now() - t0);
    if (!opts?.silent) {
      const errText = result.status === 200 ? undefined : await extractErrorText(result);
      logRequest(result.status, resolved.model, inst.id, ms, inst.template, session, errText, body, opts?.path);
      if (result.status === 200) {
        this.gateway.ok(inst.id);
        if (egress.kind === "exit" && egress.exitName) {
          this.gateway.exitOk(egress.exitName);
          this.gateway.pairOk(inst.id, egress.exitName);
        }
      } else {
        if (result.transport && egress.kind === "exit" && egress.exitName) this.gateway.exitFail(egress.exitName);
        this.gateway.fail(resolved.pinKey, inst.id, result.status, this.cfg?.instances, this.cfg?.templates, errText, parseRetryAfterMs(result.headers));
      }
    }
    return result;
  }

  /** 绑池实例的转发：候选出口 → 传输失败换出口重试 → HTTP 错误落到 (实例,出口) 或实例 ban */
  private async chatViaPool(
    resolved: Resolved,
    poolName: string,
    pool: import("./config.ts").ProxyPoolConfig,
    body: Record<string, unknown>,
    headers: Record<string, string> | undefined,
    session: string | undefined,
    opts: { silent?: boolean; path?: string } | undefined,
    apiKey: string | undefined,
    noProxy: string | undefined,
  ): Promise<ChatResult> {
    const inst = resolved.instance;
    const gw = this.gateway;
    const cfg = this.cfg;
    const attempts = 1 + Math.max(0, Math.min(5, pool.retryAttempts ?? 1));
    const tried = new Set<string>();
    const tStart = performance.now();
    let lastResult: ChatResult | null = null;
    let lastErrText: string | undefined;
    let hadCandidate = false;

    for (let i = 0; i < attempts; i++) {
      const exitName = gw.pickPoolExit(inst.id, poolName, pool, cfg.exits, tried);
      if (!exitName) break;
      hadCandidate = true;
      tried.add(exitName);
      const ex = cfg.exits[exitName];
      const proxy = this.exitProxyOf(exitName);
      const result = await this.callInstance(resolved, body, headers, {
        apiKey, proxy, noProxy: pool.noProxy || ex?.noProxy || noProxy || inst.noProxy,
      });
      result.exitName = exitName;
      lastResult = result;

      if (result.status === 200) {
        const ms = Math.round(performance.now() - tStart);
        if (!opts?.silent) {
          gw.exitOk(exitName);
          gw.pairOk(inst.id, exitName);
          gw.ok(inst.id);
          logRequest(200, resolved.model, inst.id, ms, inst.template, session, undefined, body, opts?.path);
        }
        return result;
      }

      if (result.transport) {
        if (!opts?.silent) {
          gw.exitFail(exitName);
          logSystem("pool_exit_fail", `instance=${inst.id} pool=${poolName} exit=${exitName} error=${String(result.errorText ?? "").slice(0, 120)}`, "warn");
        }
        continue; // 换下一个出口重试
      }

      // 上游真有 HTTP 响应：HTTP 错误 → 按冷却规则处理（pair 级；ban 则实例级）
      const errText = opts?.silent ? undefined : await extractErrorText(result);
      const retryAfterMs = parseRetryAfterMs(result.headers);
      if (!opts?.silent) {
        const banned = gw.pairFail(inst.id, exitName, result.status, cfg.instances, cfg.templates, errText, resolved.pinKey, retryAfterMs);
        if (banned) {
          const ms = Math.round(performance.now() - tStart);
          logRequest(result.status, resolved.model, inst.id, ms, inst.template, session, errText, body, opts?.path);
          return result;
        }
        // 额度类错误：冷却落在 (实例,出口)，本次请求内立刻换下一个候选，不冻整个实例
        if (Gateway.isQuotaError(result.status)) {
          lastErrText = errText;
          await result.body?.cancel().catch(() => {});
          continue;
        }
      }
      const ms = Math.round(performance.now() - tStart);
      if (!opts?.silent) {
        logRequest(result.status, resolved.model, inst.id, ms, inst.template, session, errText, body, opts?.path);
      }
      return result;
    }

    // 没有候选出口：池内全被筛掉 → 503（不冷却实例）
    if (!hadCandidate) {
      const msg = `pool ${poolName} has no available exit for instance ${inst.id}`;
      const res: ChatResult = {
        status: 503,
        body: new Response(JSON.stringify({ error: { message: msg, type: "pool_exhausted" } }), {
          status: 503, headers: { "content-type": "application/json" },
        }).body,
        headers: { "content-type": "application/json" },
        errorText: msg,
      };
      if (!opts?.silent) logRequest(503, resolved.model, inst.id, 0, inst.template, session, msg, body, opts?.path);
      return res;
    }

    // 尝试过的出口都失败（传输失败 / 额度冷却耗尽）→ 返回最后一次结果，不冷却实例
    const finalRes = lastResult ?? { status: 502, body: null, errorText: "pool exits failed", transport: true };
    if (!opts?.silent) {
      const ms = Math.round(performance.now() - tStart);
      logRequest(finalRes.status || 502, resolved.model, inst.id, ms, inst.template, session, lastErrText ?? finalRes.errorText, body, opts?.path);
    }
    return finalRes;
  }

  /** 实际嵌入转发；出口/key 解析同 chat。模板不支持嵌入 → 400。 */
  async embed(resolved: Resolved, body: Record<string, unknown>, session?: string, opts?: { path?: string }): Promise<ChatResult> {
    if (!resolved.template.embed) return { status: 400, body: null };
    const inst = resolved.instance;
    const keys = inst.apiKeys ?? (inst.apiKey ? [inst.apiKey] : []);
    const apiKey = this.gateway.pickKey(inst.id, keys);
    const egress = this.egressOf(inst);
    if (egress.kind === "missing") {
      return this.noEgress(503, "exit_not_found", `exit ${egress.exitName ?? ""} not found for instance ${inst.id}`, resolved, inst, opts, session, body);
    }

    if (egress.kind === "pool" && egress.poolName) {
      const pool = this.cfg.proxyPools[egress.poolName];
      if (!pool) return this.noEgress(503, "pool_not_found", `pool ${egress.poolName} not found for instance ${inst.id}`, resolved, inst, opts, session, body);
      const exitName = this.gateway.pickPoolExit(inst.id, egress.poolName, pool, this.cfg.exits);
      if (!exitName) {
        return this.noEgress(503, "pool_exhausted", `pool ${egress.poolName} has no available exit for instance ${inst.id}`, resolved, inst, opts, session, body);
      }
      const proxy = this.exitProxyOf(exitName);
      const result = await resolved.template.embed(resolved.model, body, {
        ...inst, apiKey, proxy, noProxy: pool.noProxy || inst.noProxy,
      });
      const errText = result.status === 200 ? undefined : await extractErrorText(result);
      logRequest(result.status, resolved.model, inst.id, 0, inst.template, session, errText, undefined, opts?.path);
      if (result.status === 200) {
        this.gateway.exitOk(exitName);
        this.gateway.pairOk(inst.id, exitName);
        this.gateway.ok(inst.id);
      } else if (result.transport) {
        this.gateway.exitFail(exitName);
      } else {
        this.gateway.pairFail(inst.id, exitName, result.status, this.cfg.instances, this.cfg.templates, errText, resolved.pinKey, parseRetryAfterMs(result.headers));
      }
      return result;
    }

    const proxy = egress.proxy ?? "";
    const inst2: InstanceConfig = { ...inst, apiKey, proxy, noProxy: egress.noProxy ?? inst.noProxy };
    const t0 = performance.now();
    const result = await resolved.template.embed(resolved.model, body, inst2);
    const ms = Math.round(performance.now() - t0);
    const errText = result.status === 200 ? undefined : await extractErrorText(result);
    logRequest(result.status, resolved.model, inst.id, ms, inst.template, session, errText, undefined, opts?.path);
    if (result.status === 200) this.gateway.ok(inst.id);
    else {
      this.gateway.fail(resolved.pinKey, inst.id, result.status, this.cfg?.instances, this.cfg?.templates, errText, parseRetryAfterMs(result.headers));
    }
    return result;
  }

  /** /v1/models：去重列出所有实例提供的模型 */
  modelList(): { id: string; object: string; owned_by: string }[] {
    const out: { id: string; object: string; owned_by: string }[] = [];
    const seen = new Set<string>();
    for (const [name, tpl] of this.templates) {
      for (const m of tpl.models()) {
        // 只要有一个启用的实例没禁用它，就对外列出
        const offered = this.cfg.instances.some(i =>
          i.template === name && i.enabled === true && !(i.disabledModels ?? []).includes(m));
        if (!offered) continue;
        const full = `${name}/${m}`;
        if (!seen.has(full)) { out.push({ id: full, object: "model", owned_by: name }); seen.add(full); }
      }
    }
    return out;
  }

  /** 面板：实例状态 */
  status() { return this.gateway.status(); }
}
