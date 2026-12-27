import type { ChatResult, Template } from "./provider.ts";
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

  constructor(cfg: AppConfig, seedSticky?: Map<string, StickyEntry>, onBan?: (instanceId: string, ruleName: string) => void, onCooldown?: (instanceId: string, ruleName: string, cooldownMs: number) => void, seedHealth?: Record<string, { cooldownUntil: number; fails: number; banned?: boolean; banRule?: string }>) {
    this.cfg = cfg;
    for (const [name, tcfg] of Object.entries(cfg.templates)) {
      this.templates.set(name, makeTemplate(tcfg.type, tcfg));
    }
    this.gateway = new Gateway(cfg.strategy, cfg.cooldownMs, cfg.sticky, seedSticky, cfg.quotaCooldownMs, cfg.cooldownStrategy, cfg.cooldownMaxMs, cfg.cooldownRules ?? [], onBan, onCooldown, seedHealth);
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

  /** 实际转发；失败时标记实例不健康 */
  async chat(resolved: Resolved, body: Record<string, unknown>, headers?: Record<string, string>, session?: string, opts?: { silent?: boolean; path?: string }): Promise<ChatResult> {
    // 从账号池/代理池各选一个（兼容旧单值字段；命名池优先于内联）
    const keys = resolved.instance.apiKeys ?? (resolved.instance.apiKey ? [resolved.instance.apiKey] : []);
    // 命名池 = 一个出口；「本机」= 直连（本机自身出口）。"__none__" 表示显式不走代理
    const name = resolved.instance.proxyPool;
    // ECH 直连特殊处理：proxyPool=ech 时直接传 "ECH" 给 fetchVia
    if (name === "ech") {
      const inst: InstanceConfig = { ...resolved.instance, proxy: "ECH" };
      const t0 = performance.now();
      let result;
      try {
        result = await resolved.template.chat(resolved.model, body, headers, inst);
      } catch (e) {
        logSystem("ech_error", `instance=${resolved.instance.id} error=${String(e).slice(0, 200)}`, "debug");
        throw e;
      }
      const ms = Math.round(performance.now() - t0);
      if (!opts?.silent) {
        // 失败时先取错误文本（tee 分流，不影响原 body 透传），日志与冷却规则链共用
        const errText = result.status === 200 ? undefined : await extractErrorText(result);
        logRequest(result.status, resolved.model, resolved.instance.id, ms, resolved.instance.template, session, errText, body, opts?.path);
        if (result.status === 200) this.gateway.ok(resolved.instance.id);
        else {
          this.gateway.fail(resolved.pinKey, resolved.instance.id, result.status, this.cfg?.instances, this.cfg?.templates, errText);
        }
      }
      return result;
    }
    const pool = name && name !== "__none__" ? this.cfg.proxyPools?.[name] : undefined;
    const usable = pool && pool.isActive !== false && pool.proxyUrl ? pool : undefined;
    const poolUrl = usable?.proxyUrl ?? "";
    const proxies = usable
      ? (isLocalProxy(poolUrl) ? [] : [poolUrl])
      : (resolved.instance.proxies ?? (resolved.instance.proxy ? [resolved.instance.proxy] : []));
    const apiKey = this.gateway.pickKey(resolved.instance.id, keys);
    const proxy = this.gateway.pickProxy(resolved.instance.id, proxies, "round-robin");
    const inst: InstanceConfig = { ...resolved.instance, apiKey, proxy };
    const t0 = performance.now();
    const result = await resolved.template.chat(resolved.model, body, headers, inst);
    const ms = Math.round(performance.now() - t0);
    if (!opts?.silent) {
      // 失败时先取错误文本（tee 分流，不影响原 body 透传），日志与冷却规则链共用
      const errText = result.status === 200 ? undefined : await extractErrorText(result);
      logRequest(result.status, resolved.model, resolved.instance.id, ms, resolved.instance.template, session, errText, undefined, opts?.path);
      if (result.status === 200) this.gateway.ok(resolved.instance.id);
      else {
        this.gateway.fail(resolved.pinKey, resolved.instance.id, result.status, this.cfg?.instances, this.cfg?.templates, errText);
      }
    }
    return result;
  }

  /** 实际嵌入转发；出口/key 解析同 chat。模板不支持嵌入 → 400。 */
  async embed(resolved: Resolved, body: Record<string, unknown>, session?: string, opts?: { path?: string }): Promise<ChatResult> {
    if (!resolved.template.embed) return { status: 400, body: null };
    const keys = resolved.instance.apiKeys ?? (resolved.instance.apiKey ? [resolved.instance.apiKey] : []);
    const name = resolved.instance.proxyPool;
    if (name === "ech") {
      const inst: InstanceConfig = { ...resolved.instance, proxy: "ECH" };
      const result = await resolved.template.embed(resolved.model, body, inst);
      return result;
    }
    const pool = name && name !== "__none__" ? this.cfg.proxyPools?.[name] : undefined;
    const usable = pool && pool.isActive !== false && pool.proxyUrl ? pool : undefined;
    const poolUrl = usable?.proxyUrl ?? "";
    const proxies = usable
      ? (isLocalProxy(poolUrl) ? [] : [poolUrl])
      : (resolved.instance.proxies ?? (resolved.instance.proxy ? [resolved.instance.proxy] : []));
    const apiKey = this.gateway.pickKey(resolved.instance.id, keys);
    const proxy = this.gateway.pickProxy(resolved.instance.id, proxies, "round-robin");
    const inst: InstanceConfig = { ...resolved.instance, apiKey, proxy };
    const t0 = performance.now();
    const result = await resolved.template.embed(resolved.model, body, inst);
    const ms = Math.round(performance.now() - t0);
    const errText = result.status === 200 ? undefined : await extractErrorText(result);
    logRequest(result.status, resolved.model, resolved.instance.id, ms, resolved.instance.template, session, errText, undefined, opts?.path);
    if (result.status === 200) this.gateway.ok(resolved.instance.id);
    else {
      this.gateway.fail(resolved.pinKey, resolved.instance.id, result.status, this.cfg?.instances, this.cfg?.templates, errText);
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
