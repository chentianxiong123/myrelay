import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult } from "../make.ts";

/**
 * Exa Search API（x-api-key 头）。
 * 免费额度：注册送 $10 额度（exa.ai）。
 */
async function exaSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  if (!ctx.apiKey) throw new Error("exa: missing apiKey");
  const r = await netFetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ctx.apiKey },
    body: JSON.stringify({
      query, numResults: Math.min(maxResults, 10), type: "auto",
      contents: { text: { maxCharacters: 1000 } },
    }),
  }, ctx.egress.proxy || "", {
    strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const data: any = await r.response.json();
  if (!r.response.ok) throw new Error(`exa: ${r.response.status} ${JSON.stringify(data).slice(0, 160)}`);
  const items = Array.isArray(data?.results) ? data.results : [];
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult( {
      title: item.title, url: item.url,
      snippet: item.highlights?.[0] || item.text?.slice(0, 300) || "",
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
  keyUrl: "https://exa.ai/",
  help: "注册送 $10 免费额度，需 API key（x-api-key）。",
  search: exaSearch,
};