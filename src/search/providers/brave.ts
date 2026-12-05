import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult } from "../make.ts";

/**
 * Brave Search API（X-Subscription-Token 头）。
 * 免费额度：2000 次/月（需在 brave.com/search/api 申 key）。
 */
async function braveSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  if (!ctx.apiKey) throw new Error("brave-search: missing apiKey");
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${Math.min(maxResults, 20)}`;
  const r = await netFetch(url, {
    method: "GET",
    headers: { "accept": "application/json", "X-Subscription-Token": ctx.apiKey },
  }, ctx.egress.proxy || "", {
    strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const data: any = await r.response.json();
  if (!r.response.ok) throw new Error(`brave-search: ${r.response.status} ${JSON.stringify(data).slice(0, 160)}`);
  const items = data?.web?.results;
  if (!Array.isArray(items)) return { results: [], totalResults: null };
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult( {
      title: item.title, url: item.url, snippet: item.description,
      published_at: item.page_age || item.age || null,
      favicon_url: item.meta_url?.favicon || item.favicon || null,
    }, i)),
    totalResults: typeof data?.web?.totalCount === "number" ? data.web.totalCount : null,
  };
}

export const brave: SearchProvider = {
  id: "brave-search",
  label: "Brave Search",
  keyUrl: "https://brave.com/search/api/",
  help: "免费额度 2000 次/月，需 API key（X-Subscription-Token）。",
  search: braveSearch,
};