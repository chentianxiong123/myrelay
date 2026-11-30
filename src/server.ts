import { ZenProvider } from "./providers/zen.ts";
import { OpenAIProvider } from "./providers/openai.ts";
import type { Provider } from "./provider.ts";
import { Router } from "./router.ts";
import type { AppConfig, ProviderConfig } from "./config.ts";

export function buildRouter(cfg: AppConfig): Router {
  const providers = new Map<string, Provider>();
  for (const [name, pcfg] of Object.entries(cfg.providers)) {
    providers.set(name, pcfg.kind === "zen" ? new ZenProvider(pcfg, cfg.proxy) : new OpenAIProvider(pcfg as ProviderConfig));
  }
  return new Router(providers, cfg.default, cfg.strategy ?? "fallback", cfg.stickyLimit ?? 1);
}

function json(status: number, obj: unknown): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Bun.serve 入口。上游响应体原样管道给下游，不做任何缓冲——SSE 才能实时流。
 */
export function createServer(cfg: AppConfig) {
  const router = buildRouter(cfg);

  const authed = (req: Request): boolean => {
    if (!cfg.token) return true;
    return req.headers.get("authorization") === `Bearer ${cfg.token}`;
  };

  return Bun.serve({
    hostname: cfg.bind,
    port: cfg.port,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;

      if (!authed(req)) return json(401, { error: "unauthorized" });

      if (req.method === "GET") {
        if (path.startsWith("/v1/models")) {
          return json(200, { object: "list", data: router.modelList() });
        }
        if (path === "/health" || path === "/__health") {
          return json(200, { status: "ok", providers: [...router.providers.keys()] });
        }
        return json(404, { error: "not found" });
      }

      if (req.method === "POST" && (path === "/v1/chat/completions" || path === "/chat/completions")) {
        let body: Record<string, any>;
        try {
          body = (await req.json()) as Record<string, any>;
        } catch {
          return json(400, { error: "invalid json" });
        }

        const resolved = router.resolve(String(body.model ?? ""));
        if (!resolved) return json(404, { error: `unknown model: ${body.model}` });

        // 小写键的原始 header：客户端自带的 session id 要靠它识别
        const rawHeaders: Record<string, string> = {};
        req.headers.forEach((v, k) => {
          rawHeaders[k] = v;
        });

        const result = await resolved.provider.chat(resolved.model, body, rawHeaders);

        if (result.status === 200 && result.body) {
          const headers: Record<string, string> = { ...(result.headers ?? {}) };
          if (!headers["content-type"]) headers["content-type"] = "text/event-stream";
          headers["cache-control"] = "no-cache";
          return new Response(result.body, { status: 200, headers });
        }

        // 非 200：把上游的错误体透出来，别吞掉
        let text = "";
        try {
          text = result.body ? await new Response(result.body).text() : "";
        } catch {
          /* ignore */
        }
        return new Response(text || JSON.stringify({ error: `upstream ${result.status}` }), {
          status: result.status,
          headers: { "content-type": "application/json", ...(result.headers ?? {}) },
        });
      }

      return json(404, { error: "not found" });
    },
  });
}