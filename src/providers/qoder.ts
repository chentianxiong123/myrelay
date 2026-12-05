import { chatReqToQoder, qoderStreamToChat } from "../protocols/qoder.ts";
import { aesCbcEncryptB64, encodeBody as encodeBodyStr, md5hex, randomHex, rsaWrapB64 } from "../crypto/cosy.ts";
import { randomUUID } from "node:crypto";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";

/**
 * Qoder 模板 —— **源码级**对接 Qoder 原生协议（不是 OpenAI 兼容路径）。
 *
 * 协议参考 shuishuipingan/trae2api-hub 的 trae_qoder.py（含 COSY 签名），
 * 以及 EchoPing07/Qoder-2API-Go（双区）。
 *
 * 端点：
 *   POST {base}/algo/api/v2/service/pro/sse/agent_chat_generation
 *        ?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1
 *   base：国内版 https://gateway.qoder.com.cn / 国际版 https://api1.qoder.sh
 *
 * 三条硬约束（照抄，踩过的坑）：
 *   1. 模型放 `model_config.key`，**没有顶层 model 字段**；
 *   2. **绝不能发 `business` 块**——带上它上游回 1210「API 调用参数有误」；
 *   3. body 先过 Encode=1 置换编码，签名覆盖的是**编码后**的字节。
 *
 * 认证 = COSY 三段 Bearer：`Bearer COSY.<payload_b64>.<md5>`，
 * 每次请求随机 AES-128 key 兼作 IV 加密 info 块，再用网关 RSA 公钥包裹。
 *
 * 另保留 `cosy:false` 的旧基础版路径（PAT 直接 Bearer），便于对比/回退。
 */

const COSY_VERSION = "1.1.38";
const CLIENT_TYPE = "5";
const MACHINE_TYPE = "5";
const DATA_POLICY = "disagree";
const LOGIN_VERSION = "v2";
const MACHINE_OS = "x86_64_linux";

/** 聊天端点（含 Encode=1 查询串） */
const PATH_CHAT = "/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1";
/** 签名覆盖的路径：去掉网关路由掉的 /algo 前缀，**不含 query**（urlparse().path 语义） */
const SIG_PATH = "/api/v2/service/pro/sse/agent_chat_generation";

const DEFAULT_MODELS = ["ultimate", "auto", "performance", "efficient", "lite"];
const DEFAULTS = { cn: "https://gateway.qoder.com.cn", intl: "https://api1.qoder.sh" } as const;

export class QoderTemplate implements Template {
  readonly type = "qoder";
  private base: string;
  private modelsList: string[];
  private cosy: boolean;

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? "").replace(/\/$/, "");
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
    this.cosy = cfg.cosy !== false;
  }

  models(): string[] { return this.modelsList; }

  /** 组装一次请求的完整 COSY 头（每步都承重，少一个换行网关就回签名错误而不是 401） */
  private cosyHeaders(
    instance: InstanceConfig,
    encodedBody: string,
    ts: string,
  ): Record<string, string> {
    const aesKey = randomHex(8); // 16 个 hex 字符 → 16 字节
    const infoB64 = aesCbcEncryptB64(JSON.stringify({
      uid: instance.userId ?? "",
      security_oauth_token: instance.apiKey ?? "",
      name: instance.name ?? "",
      aid: "",
      email: instance.email ?? "",
    }), aesKey);
    const cosyKey = rsaWrapB64(aesKey);
    const payloadB64 = Buffer.from(JSON.stringify({
      version: "v1",
      requestId: randomUUID(),
      info: infoB64,
      cosyVersion: COSY_VERSION,
      ideVersion: "",
    })).toString("base64");
    const sig = md5hex(`${payloadB64}\n${cosyKey}\n${ts}\n${encodedBody}\n${SIG_PATH}`);
    const machineId = instance.machineId ?? "";
    return {
      "Authorization": `Bearer COSY.${payloadB64}.${sig}`,
      "Cosy-Key": cosyKey,
      "Cosy-User": instance.userId ?? "",
      "Cosy-Date": ts,
      "Cosy-Version": COSY_VERSION,
      "Cosy-Machineid": machineId,
      "Cosy-Machinetoken": machineId,
      "Cosy-Machinetype": MACHINE_TYPE,
      "Cosy-Machineos": MACHINE_OS,
      "Cosy-Clienttype": CLIENT_TYPE,
      "Cosy-Clientip": "127.0.0.1",
      "Cosy-Bodyhash": md5hex(encodedBody),
      "Cosy-Bodylength": String(Buffer.byteLength(encodedBody, "utf8")),
      "Cosy-Sigpath": SIG_PATH,
      "Cosy-Data-Policy": DATA_POLICY,
      "Cosy-Organization-Id": "",
      "Cosy-Organization-Tags": "",
      "Login-Version": LOGIN_VERSION,
      "X-Request-Id": randomUUID(),
    };
  }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const t0 = Date.now();
    // 实例级 realm / cosy 覆盖模板默认；显式 upstream 以它为准
    const realm: "cn" | "intl" = instance.realm === "intl" ? "intl" : "cn";
    const cosy = instance.cosy === undefined ? this.cosy : instance.cosy === true;
    const base = this.base || DEFAULTS[realm];
    const payloadJson = JSON.stringify(chatReqToQoder(body, model));
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "accept": "text/event-stream",
        "accept-encoding": "identity",
      };
      const url = `${base}${PATH_CHAT}`;

      if (cosy) {
        const encoded = encodeBodyStr(payloadJson);
        const ts = String(Math.floor(Date.now() / 1000));
        Object.assign(headers, this.cosyHeaders(instance, encoded, ts));
        headers["X-Model-Key"] = model;
        headers["X-Model-Source"] = "system";
        headers["user-agent"] = "Go-http-client/2.0";
        const resp = await fetchVia(url, {
          method: "POST", headers, body: encoded,
        }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
        const ms = Date.now() - t0;
        log(instance.id, model, "cosy", "status", resp.status, `${(ms / 1000).toFixed(2)}s`);
        record(resp.status, this.type, resp.status === 401 || resp.status === 403 ? "auth_expired" : undefined, instance.id);
        const out: Record<string, string> = {};
        const ct = resp.headers.get("content-type");
        if (ct) out["content-type"] = ct;
        return { status: resp.status, body: resp.body ? qoderStreamToChat(resp.body, model) : null, headers: out };
      }

      // 回退路径：PAT 直接 Bearer（myrelay 原基础版）
      const key = instance.apiKey || "";
      if (key) headers.authorization = `Bearer ${key}`;
      const resp = await fetchVia(url, {
        method: "POST", headers, body: payloadJson,
      }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      const ms = Date.now() - t0;
      log(instance.id, model, "bearer", "status", resp.status, `${(ms / 1000).toFixed(2)}s`);
      record(resp.status, this.type, undefined, instance.id);
      const out: Record<string, string> = {};
      const ct = resp.headers.get("content-type");
      if (ct) out["content-type"] = ct;
      return { status: resp.status, body: resp.body ? qoderStreamToChat(resp.body, model) : null, headers: out };
    } catch (e) {
      const err = String(e).slice(0, 160);
      log(instance.id, model, "fetch-error", err);
      record(502, this.type, err, instance.id);
      return { status: 502, body: null };
    }
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}] [qoder]`, ...a);
}