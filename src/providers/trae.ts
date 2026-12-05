import { chatReqToTrae, traeStreamToChat } from "../protocols/trae.ts";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";

/**
 * Trae 模板 —— **源码级**对接 Trae IDE 数据面（不是指向外部网关）。
 *
 * 协议参考实现：shuishuipingan/trae2api-hub 的 trae_client.py。
 * 要点（实测结论，照抄）：
 *   - 端点  POST {core}/api/ide/v1/llm_raw_chat
 *   - 鉴权  x-ide-token + Authorization（同一个 access token），
 *           国内版前缀 `Cloud-IDE-JWT`，国际版是 `Bearer`；
 *   - **不需要 COSY 签名**（那是 Qoder 那套 RSA/AES + MD5），Trae 没有；
 *   - 国际版必须带当前客户端版本头，否则 4015 风控；
 *   - 上游永远返回 SSE（event: output / token_usage / done）。
 *
 * 额度：国内版个人 Free = 每月登录送 500 积分 + 每日签到；
 *       国际版无签到（ug 接口 404）。
 */

const APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8";
const PLUGIN_CHANNEL = "icube-ai";
const IDE_VERSION_CODE = "20260212";

const PATH_CHAT = "/api/ide/v1/llm_raw_chat";
const PATH_MODEL_LIST = "/api/ide/v1/model_list";

/** core 数据面主机（api.trae.com.cn 只承接 CloudIDE/OAuth/pay，打 /api/ide/v1/* 是 404） */
const CORES = {
  cn: ["https://trae-api-cn.mchost.guru"],
  intl: ["https://core-normal.traeapi.us", "https://core-normal.trae.ai", "https://coresg-normal.trae.ai"],
} as const;

const DEFAULT_MODELS = ["deepseek-v4.1-flash", "glm-5.3-flash", "Doubao-Seed-2.1-Turbo"];

export class TraeTemplate implements Template {
  readonly type = "trae";
  private realm: "cn" | "intl";
  private cores: string[];
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.realm = cfg.realm === "intl" ? "intl" : "cn";
    const up = (cfg.upstream ?? "").replace(/\/$/, "");
    this.cores = up ? [up] : [...CORES[this.realm]];
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
  }

  models(): string[] { return this.modelsList; }

  /** 模型列表端点（面板探测可用）；需要同一批鉴权头 */
  modelListUrl(): string { return `${this.cores[0]}${PATH_MODEL_LIST}`; }

  private authHeaders(token: string, realm: "cn" | "intl"): Record<string, string> {
    const h: Record<string, string> = {
      "X-App-Id": APP_ID,
      "x-plugin-channel": PLUGIN_CHANNEL,
      "x-ide-token": token,
      "content-type": "application/json",
      "accept": "text/event-stream",
      "cache-control": "no-cache",
    };
    if (realm === "intl") {
      // 国际版 raw_chat 用 Bearer（不是 Cloud-IDE-JWT），且必须当前客户端版本
      h["Authorization"] = `Bearer ${token}`;
      h["x-ide-version-code"] = "20260924";
      h["x-ide-version"] = "3.6.2";
      h["x-app-version"] = "3.6.2";
      h["x-app-version-code"] = "20260924";
      h["user-agent"] = "TraeClient/TTNet";
      h["store-country-code"] = "us";
    } else {
      h["Authorization"] = `Cloud-IDE-JWT ${token}`;
      h["x-ide-version-code"] = IDE_VERSION_CODE;
      h["user-agent"] = "Trae CN/3.4.3";
    }
    return h;
  }

  async chat(
    model: string,
    body: Record<string, any>,
    _h: Record<string, string> | undefined,
    instance: InstanceConfig,
  ): Promise<ChatResult> {
    const token = instance.apiKey || "";
    const realm: "cn" | "intl" = instance.realm === "intl" ? "intl" : this.realm;
    const base = this.authHeaders(token, realm);
    // 实例级 realm 覆盖也要带主机列表；显式 upstream 时以它为准
    const cores = this.cfg.upstream ? this.cores : [...CORES[realm]];
    // 可选设备头：账号被 4015 风控时补上（来自 Trae 客户端本地凭证）
    if (instance.deviceId) base["X-Device-Id"] = String(instance.deviceId);
    if (instance.machineId) base["X-Machine-Id"] = String(instance.machineId);
    base["X-Request-Id"] = `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 12)}`;

    const payload = JSON.stringify(chatReqToTrae(body, model));
    const t0 = Date.now();
    let lastErr = "";
    // 只在"连不上"时切换备选主机；HTTP 状态码/业务错误立即返回，避免把 4015 风控当网络抖动重放
    for (const host of cores) {
      try {
        const resp = await fetchVia(`${host}${PATH_CHAT}`, {
          method: "POST", headers: base, body: payload,
        }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
        const ms = Date.now() - t0;
        log(instance.id, model, realm, "status", resp.status, `${(ms / 1000).toFixed(2)}s`);
        record(resp.status, this.type, resp.status === 4008 ? "quota_exceeded" : undefined, instance.id);
        const out: Record<string, string> = {};
        const ct = resp.headers.get("content-type");
        if (ct) out["content-type"] = ct;
        if (resp.status === 4008) {
          // 官方免费额度用尽（trae2api-hub 也是统一转 429）
          out["retry-after"] = "60";
          return {
            status: 429,
            headers: out,
            body: new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(new TextEncoder().encode(JSON.stringify({
                  error: { message: "Trae 免费额度已用尽（4008 quota exceeded），每日签到后可恢复", type: "quota_exceeded" },
                })));
                c.close();
              },
            }),
          };
        }
        return { status: resp.status, body: resp.body ? traeStreamToChat(resp.body, model) : null, headers: out };
      } catch (e) {
        lastErr = String(e).slice(0, 160);
      }
    }
    log(instance.id, model, "fetch-error", lastErr);
    record(502, this.type, lastErr, instance.id);
    return { status: 502, body: null };
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}] [trae]`, ...a);
}