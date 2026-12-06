import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult } from "../make.ts";

/**
 * Parallel 免密钥搜索：公共 Streamable-HTTP MCP（search.parallel.ai/mcp）的 web_search 工具。
 * REST /v1/search 要 x-api-key；匿名走 MCP 免费层（突发会 429，有 key 则同请求头携带提额）。
 * 自带索引 + 长摘录；objective 描述目标，search_queries 是 3-6 词关键词（最多 5 条）。
 */
const MCP_URL = "https://search.parallel.ai/mcp";

function newHex(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
}

/** 兼容 application/json 与 SSE（data: 行）两种 MCP 响应 */
function parseRpcBody(text: string): any {
  const t = text.trim();
  if (t.startsWith("{") || t.startsWith("[")) return JSON.parse(t);
  const data = t.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("\n");
  return JSON.parse(data);
}

async function rpc(
  method: string, params: Record<string, unknown>, ctx: SearchCtx, session?: string,
): Promise<{ result: any; session: string | null }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "accept": "application/json, text/event-stream",
  };
  if (session) headers["Mcp-Session-Id"] = session;
  if (ctx.apiKey) headers["x-api-key"] = ctx.apiKey;
  const r = await netFetch(MCP_URL, {
    method: "POST", headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }, ctx.egress.proxy || "", {
    noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const payload = parseRpcBody(await r.response.text());
  if (payload?.error) throw new Error(`parallel: ${method} ${JSON.stringify(payload.error).slice(0, 180)}`);
  return { result: payload?.result, session: r.response.headers.get("mcp-session-id") };
}

async function parallelSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18", capabilities: {},
    clientInfo: { name: "myrelay", version: "1.0" },
  }, ctx);
  const session = init.session ?? "";
  const ex = ctx.extra ?? {};
  const searchQueries = Array.isArray(ex.search_queries) && ex.search_queries.length
    ? ex.search_queries.map((v: unknown) => String(v)).slice(0, 5)
    : [query];
  const args: Record<string, unknown> = {
    objective: typeof ex.objective === "string" && ex.objective ? ex.objective : query,
    search_queries: searchQueries,
    session_id: newHex(),
  };
  const call = await rpc("tools/call", { name: "web_search", arguments: args }, ctx, session);
  if (call.result?.isError) {
    const text = call.result?.content?.find?.((c: any) => c?.type === "text")?.text ?? "";
    throw new Error(`parallel: web_search ${String(text).slice(0, 200)}`);
  }
  let data: any = call.result?.structuredContent;
  if (!data) {
    const text = call.result?.content?.find?.((c: any) => c?.type === "text")?.text ?? "{}";
    data = JSON.parse(text);
  }
  const items = Array.isArray(data?.results) ? data.results : [];
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult({
      title: item.title || "",
      url: item.url || "",
      snippet: Array.isArray(item.excerpts) ? item.excerpts.join(" … ") : "",
      published_at: item.publish_date || null,
      source_type: "parallel",
    }, i)),
    totalResults: null,
    raw: { search_id: data?.search_id ?? null, session_id: data?.session_id ?? null },
  };
}

export const parallel: SearchProvider = {
  id: "parallel",
  label: "Parallel",
  noAuth: true,
  keyUrl: "https://parallel.ai/",
  help: "免 key 公共 MCP（search.parallel.ai/mcp 的 web_search），匿名免费层突发会 429；有 x-api-key 可提额。objective/search_queries 检索，自带索引 + 长摘录。",
  search: parallelSearch,
};
