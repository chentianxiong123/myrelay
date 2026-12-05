import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult } from "../make.ts";

/**
 * Serper Google Search API（X-API-KEY 头）。
 * 注册送 2500 次免费额度（serper.dev）。
 * search_type=news 时走 /news，归一化 news 数组。
 */
async function serperSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  if (!ctx.apiKey) throw new Error("serper: missing apiKey");
  const isNews = String(ctx.extra?.search_type ?? "") === "news";
  const url = isNews ? "https://google.serper.dev/news" : "https://google.serper.dev/search";
  const r = await netFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "X-API-KEY": ctx.apiKey },
    body: JSON.stringify({ q: query, num: Math.min(maxResults, 10), ...(isNews ? { gl: "cn", hl: "zh-cn" } : {}) }),
  }, ctx.egress.proxy || "", {
    strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const data: any = await r.response.json();
  if (!r.response.ok) throw new Error(`serper: ${r.response.status} ${JSON.stringify(data).slice(0, 160)}`);
  const items = isNews ? data?.news : data?.organic;
  if (!Array.isArray(items)) return { results: [], totalResults: null };
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult( {
      title: item.title, url: item.link, snippet: item.snippet || item.description || "",
      published_at: item.date || null,
    }, i)),
    totalResults: typeof data?.searchParameters?.totalResults === "number" ? data.searchParameters.totalResults : null,
  };
}

export const serper: SearchProvider = {
  id: "serper",
  label: "Serper (Google)",
  keyUrl: "https://serper.dev/",
  help: "注册送 2500 次免费额度，需 API key（X-API-KEY）。",
  search: serperSearch,
};