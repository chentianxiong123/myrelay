import { cursorStreamToChat, chatReqToCursor } from "../protocols/cursor.ts";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";

/**
 * Cursor 模板 —— **源码级**对接 Cursor 的匿名 Web 端点。
 *
 * 协议参考 Xchat1/cursor2api-go：
 *   POST https://cursor.com/api/chat
 *   body: {context:[], model:"google/gemini-3-flash", id:<16hex>,
 *          messages:[{role, parts:[{type:"text",text}]}], trigger:"submit-message"}
 *
 * 关键点（参考实现的实测结论，照抄）：
 *   - **无 Authorization**：这是匿名 Web 端点，不校验 sk- API key，也不需要登录态；
 *   - `x-is-human` 已不再校验，发空串即可（TS 版参考实现即如此）；
 *   - 上游永远流式返回，**没有 stream 字段**；
 *   - 免费档选 `google/gemini-3-flash`（官方 Free 套餐不受那几条 50 次限额）；
 *   - 403 是风控（指纹/Cloudflare），参考实现的做法是换指纹重试。
 *
 * 可选凭据：instance.apiKey 当作浏览器 Cookie 串传（过 Vercel 安全验证用），
 * 不是必填。
 */

const DEFAULT_MODELS = ["gemini-3-flash", "gemini-3-flash-thinking"];

export class CursorTemplate implements Template {
  readonly type = "cursor";
  private base: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? "https://cursor.com").replace(/\/$/, "");
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
  }

  models(): string[] { return this.modelsList; }

  private browserHeaders(): Record<string, string> {
    return {
      "accept": "*/*",
      "accept-language": "zh-CN,zh;q=0.9",
      "content-type": "application/json",
      origin: "https://cursor.com",
      "priority": "u=1, i",
      "referer": "https://cursor.com/",
      "sec-ch-ua": '"Chromium";v="140", "Not-A.Brand";v="24", "Google Chrome";v="140"',
      "sec-ch-ua-arch": "x86",
      "sec-ch-ua-bitness": "64",
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Windows"',
      "sec-ch-ua-platform-version": "10.0.0",
      "sec-fetch-dest": "empty",
      "sec-fetch-mode": "cors",
      "sec-fetch-site": "same-origin",
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
      "x-is-human": "",
    };
  }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const headers = this.browserHeaders();
    const cookie = instance.apiKey || "";
    if (cookie) headers["cookie"] = cookie;
    const t0 = Date.now();
    try {
      const resp = await fetchVia(`${this.base}/api/chat`, {
        method: "POST", headers, body: JSON.stringify(chatReqToCursor(body, model)),
      }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      const ms = Date.now() - t0;
      log(instance.id, model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`);
      record(resp.status, this.type, resp.status === 403 ? "risk_control" : undefined, instance.id);
      const out: Record<string, string> = {};
      const ct = resp.headers.get("content-type");
      if (ct) out["content-type"] = ct;
      if (resp.status === 403) {
        // 风控：换出口（代理池轮换）是唯一有效对策，这里如实透传
        return {
          status: 403,
          headers: out,
          body: new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(new TextEncoder().encode(JSON.stringify({
                error: { message: "Cursor 风控拒绝（403，Access Denied / Cloudflare）。换一个出口代理或稍后重试", type: "risk_control" },
              })));
              c.close();
            },
          }),
        };
      }
      return { status: resp.status, body: resp.body ? cursorStreamToChat(resp.body, model) : null, headers: out };
    } catch (e) {
      const err = String(e).slice(0, 160);
      log(instance.id, model, "fetch-error", err);
      record(502, this.type, err, instance.id);
      return { status: 502, body: null };
    }
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}] [cursor]`, ...a);
}