import { Router } from "./router.ts";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { projectRoot } from "./config.ts";
import type { AppConfig } from "./config.ts";
import { getLogs, getSummary, getRouteStats, clearLogs } from "./stats.ts";

export function buildRouter(cfg: AppConfig): Router {
  return new Router(cfg);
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
          return json(200, { status: "ok", templates: [...router.templates.keys()], instances: cfg.instances.length });
        }
        // ---- 面板 API ----
        if (path === "/api/stats/summary") return json(200, getSummary());
        if (path === "/api/stats/routes") return json(200, getRouteStats());
        if (path === "/api/logs") {
          const limit = Number(url.searchParams.get("limit") ?? 100);
          return json(200, getLogs(limit));
        }
        if (path === "/api/config") {
          const templates = Object.entries(cfg.templates).map(([name, t]) => ({
            name, type: t.type, upstream: t.upstream ?? "", models: t.models ?? [],
          }));
          const gw = router.status();
          const instances = cfg.instances.map(i => ({
            ...i,
            apiKey: i.apiKey ? `${i.apiKey.slice(0, 6)}...` : "",
            health: gw.health[i.id] ?? null,
          }));
          return json(200, { templates, instances, models: router.modelList(), stickyCount: Object.keys(gw.sticky).length });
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
      if (req.method === "POST" && path === "/api/instance/update") {
        // 更新某个实例的 proxy / apiKey / enabled（写 config.json，需重启生效）
        let body: any;
        try { body = await req.json(); } catch { return json(400, { error: "invalid json" }); }
        const cfgPath = join(projectRoot(), "config.json");
        try {
          const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
          const id = String(body.id ?? "");
          const inst = (raw.instances ?? []).find((i: any) => i.id === id);
          // 兼容旧 config（没 instances 时改 providers）
          const target = inst ?? Object.values(raw.providers ?? {}).find((p: any) => true);
          if (!target) return json(404, { error: `unknown instance: ${id}` });
          if (body.proxy !== undefined) target.proxy = String(body.proxy);
          if (body.apiKey !== undefined && !String(body.apiKey).includes("...")) {
            if (inst) target.apiKey = String(body.apiKey); else target.api_key = String(body.apiKey);
          }
          if (body.enabled !== undefined) target.enabled = !!body.enabled;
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

        // 小写键的原始 header：客户端自带的 session id 要靠它识别
        const rawHeaders: Record<string, string> = {};
        req.headers.forEach((v, k) => { rawHeaders[k] = v; });
        const session =
          rawHeaders["x-session-id"] ||
          rawHeaders["x-opencode-session"] ||
          (Array.isArray(body.messages)
            ? (body.messages.find((x: any) => x?.role === "user")?.content as string) || ""
            : "") ||
          "default";

        const resolved = router.pick(String(body.model ?? ""), String(session));
        if (!resolved) return json(404, { error: `unknown model: ${body.model}` });

        const result = await router.chat(resolved, body, rawHeaders, String(session));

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