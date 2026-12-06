import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult } from "../make.ts";

/**
 * Exa：有 key 走 REST /search（注册送 $10）；无 key 走官方匿名 MCP（mcp.exa.ai/mcp 的
 * web_search_exa，免费限速）。keyless 要求 IPv4 直连，走代理/V6 可能被 403。
 */
const MCP_URL = "https://mcp.exa.ai/mcp";

/** 兼容 JSON 与 SSE（data: 行）两种 MCP 响应 */
function parseRpcBody(text: string): any {
  const t = text.trim();
  if (t.startsWith("{") || t.startsWith("[")) return JSON.parse(t);
  const data = t.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("\n");
  return JSON.parse(data);
}

async function mcpRpc(
  method: string, params: Record<string, unknown>, ctx: SearchCtx, session?: string,
): Promise<any> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "accept": "application/json, text/event-stream",
  };
  if (session) headers["Mcp-Session-Id"] = session;
  const r = await netFetch(MCP_URL, {
    method: "POST", headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }, ctx.egress.proxy || "", {
    noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const payload = parseRpcBody(await r.response.text());
  if (payload?.error) throw new Error(`exa: ${method} ${JSON.stringify(payload.error).slice(0, 180)}`);
  return { result: payload?.result, session: r.response.headers.get("mcp-session-id") };
}

/** web_search_exa 返回纯文本块：Title:/URL:/Published:/Author:/Highlights: */
function parseMcpText(text: string, maxResults: number): SearchOutcome {
  const out: Array<{ title: string; url: string; snippet: string; published_at: string | null; author: string | null }> = [];
  const blocks = text.split(/(?=^Title: )/m);
  for (const block of blocks) {
    if (out.length >= maxResults) break;
    const title = /^Title: (.+)$/m.exec(block)?.[1]?.trim() ?? "";
    const url = /^URL: (.+)$/m.exec(block)?.[1]?.trim() ?? "";
    if (!url) continue;
    const published = /^Published: (.+)$/m.exec(block)?.[1]?.trim() ?? "";
    const author = /^Author: (.+)$/m.exec(block)?.[1]?.trim() ?? "";
    const snippet = block.slice(block.indexOf("Highlights:") + "Highlights:".length).trim();
    out.push({
      title, url, snippet,
      published_at: published && published !== "N/A" ? published : null,
      author: author && author !== "N/A" ? author : null,
    });
  }
  return { results: out.map((r, i) => makeResult(r, i)), totalResults: null };
}

async function exaKeyless(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  const init = await mcpRpc("initialize", {
    protocolVersion: "2025-06-18", capabilities: {},
    clientInfo: { name: "myrelay", version: "1.0" },
  }, ctx);
  const ex = ctx.extra ?? {};
  const args: Record<string, unknown> = {
    query,
    objective: typeof ex.objective === "string" && ex.objective ? ex.objective : `Find web pages that answer: ${query}`,
    numResults: Math.min(maxResults, 10),
  };
  const call = await mcpRpc("tools/call", { name: "web_search_exa", arguments: args }, ctx, init.session ?? "");
  if (call.result?.isError) {
    const text = call.result?.content?.find?.((c: any) => c?.type === "text")?.text ?? "";
    throw new Error(`exa: web_search_exa ${String(text).slice(0, 200)}`);
  }
  const text = call.result?.content?.find?.((c: any) => c?.type === "text")?.text ?? "";
  return parseMcpText(text, maxResults);
}

async function exaSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  if (!ctx.apiKey) return exaKeyless(query, maxResults, ctx);
  const ex = ctx.extra ?? {};
  const r = await netFetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ctx.apiKey },
    body: JSON.stringify({
      query, numResults: Math.min(maxResults, 10),
      type: ["auto", "neural", "keyword"].includes(String(ex.type)) ? String(ex.type) : "auto",
      contents: { text: { maxCharacters: 1000 } },
      ...(ex.include_domains ? { includeDomains: String(ex.include_domains).split(/[,\s]+/).filter(Boolean) } : {}),
      ...(ex.exclude_domains ? { excludeDomains: String(ex.exclude_domains).split(/[,\s]+/).filter(Boolean) } : {}),
      ...(ex.category ? { category: String(ex.category) } : {}),
    }),
  }, ctx.egress.proxy || "", {
    noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const data: any = await r.response.json();
  if (!r.response.ok) throw new Error(`exa: ${r.response.status} ${JSON.stringify(data).slice(0, 160)}`);
  const items = Array.isArray(data?.results) ? data.results : [];
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult( {
      title: item.title, url: item.url,
      snippet: (Array.isArray(item.highlights) ? item.highlights.join(" … ") : item.highlights) || item.text?.slice(0, 300) || "",
      score: item.score, published_at: item.publishedDate || null,
      favicon_url: item.favicon || null, author: item.author || null,
      image_url: item.image || null,
    }, i)),
    totalResults: null,
  };
}

export const exa: SearchProvider = {
  id: "exa",
  label: "Exa",
  noAuth: true,
  optionalKey: true,
  keyUrl: "https://exa.ai/",
  help: "免 key：官方匿名 MCP（mcp.exa.ai/mcp 的 web_search_exa，免费限速，需 IPv4 直连）；填 key 走 REST（注册送 $10 + $10/月）。",
  search: exaSearch,
};
