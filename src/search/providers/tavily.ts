import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult } from "../make.ts";

/**
 * Tavily Search API（Bearer 头）。
 * 免费额度：1000 credits/月（tavily.com 注册即送）。
 */
async function tavilySearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  if (!ctx.apiKey) throw new Error("tavily: missing apiKey");
  const r = await netFetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json", "authorization": `Bearer ${ctx.apiKey}` },
    body: JSON.stringify({
      query, max_results: Math.min(maxResults, 10),
      include_answer: ctx.extra?.include_answer === true || ctx.extra?.include_answer === "true",
      search_depth: ctx.extra?.search_depth === "advanced" ? "advanced" : "basic",
      topic: ctx.extra?.topic === "news" ? "news" : "general",
      ...(ctx.extra?.include_domains ? { include_domains: String(ctx.extra.include_domains).split(/[,\s]+/).filter(Boolean) } : {}),
      ...(ctx.extra?.exclude_domains ? { exclude_domains: String(ctx.extra.exclude_domains).split(/[,\s]+/).filter(Boolean) } : {}),
    }),
  }, ctx.egress.proxy || "", {
    noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const data: any = await r.response.json();
  if (!r.response.ok) throw new Error(`tavily: ${r.response.status} ${JSON.stringify(data).slice(0, 160)}`);
  const items = Array.isArray(data?.results) ? data.results : [];
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult( {
      title: item.title, url: item.url, snippet: item.content || "",
      score: item.score, published_at: item.published_date || null,
      source_type: null, image_url: null,
    }, i)),
    totalResults: null,
    answer: typeof data?.answer === "string" ? data.answer : null,
  };
}

export const tavily: SearchProvider = {
  id: "tavily",
  label: "Tavily",
  keyUrl: "https://tavily.com/",
  help: "免费额度 1000 credits/月，需 API key（Bearer）。",
  search: tavilySearch,
};