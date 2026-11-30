import { ZenProvider } from "./providers/zen.ts";
import { OpenAIProvider } from "./providers/openai.ts";
import type { Provider } from "./provider.ts";
import { Router } from "./router.ts";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { projectRoot } from "./config.ts";
import type { AppConfig, ProviderConfig } from "./config.ts";
import { getLogs, getSummary, getRouteStats, clearLogs } from "./stats.ts";

export function buildRouter(cfg: AppConfig): Router {
  const providers = new Map<string, Provider>();
  for (const [name, pcfg] of Object.entries(cfg.providers)) {
    providers.set(name, pcfg.kind === "zen" ? new ZenProvider(pcfg) : new OpenAIProvider(pcfg as ProviderConfig));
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

      // ---- 管理面板静态页（web/dist）----
      if (req.method === "GET" && (path === "/" || path === "/panel" || path.startsWith("/assets/"))) {
        const dist = join(projectRoot(), "web", "dist");
        const rel = path === "/" || path === "/panel" ? "index.html" : path.slice(1);
        const file = join(dist, rel);
        // 防目录穿越
        if (!file.startsWith(dist) || !existsSync(file)) return json(404, { error: "not found" });
        const mime: Record<string, string> = {
          ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json",
        };
        return new Response(readFileSync(file), { headers: { "content-type": mime[extname(file)] ?? "application/octet-stream" } });
      }

      if (req.method === "GET") {
        if (path.startsWith("/v1/models")) {
          return json(200, { object: "list", data: router.modelList() });
        }
        if (path === "/health" || path === "/__health") {
          return json(200, { status: "ok", providers: [...router.providers.keys()] });
        }
        // ---- 面板 API ----
        if (path === "/api/stats/summary") return json(200, getSummary());
        if (path === "/api/stats/routes") return json(200, getRouteStats());
        if (path === "/api/logs") {
          const limit = Number(url.searchParams.get("limit") ?? 100);
          return json(200, getLogs(limit));
        }
        if (path === "/api/config") {
          // 极简视图：每个 provider 独立配置（代理/key 脱敏）
          const providers = Object.entries(cfg.providers).map(([name, p]) => ({
            name,
            kind: p.kind,
            upstream: p.upstream ?? p.base_url ?? "",
            models: p.models ?? [],
            proxy: p.proxy ?? "",
            apiKey: p.api_key ? `${p.api_key.slice(0, 6)}...` : "",
          }));
          return json(200, { providers, models: router.modelList() });
        }
        return json(404, { error: "not found" });
      }

      if (req.method === "POST" && path === "/api/proxy/test") {
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const { testProxy } = await import("./net.ts");
        const r = await testProxy(String(body.proxyUrl ?? ""));
        return json(200, r);
      }

      if (req.method === "POST" && path === "/api/logs/clear") {
        clearLogs();
        return json(200, { ok: true });
      }
      if (req.method === "POST" && path === "/api/provider/update") {
        // 更新某个 provider 的 proxy / api_key（写 config.json，需重启生效）
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const name = String(body.name ?? "");
          const p = raw.providers?.[name];
          if (!p) return json(404, { error: `unknown provider: ${name}` });
          if (body.proxy !== undefined) p.proxy = String(body.proxy);
          if (body.apiKey !== undefined && !String(body.apiKey).includes("...")) p.api_key = String(body.apiKey);
          writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
          return json(200, { ok: true, note: "需重启服务生效" });
        } catch (e) {
          return json(500, { error: String(e).slice(0, 120) });
        }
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