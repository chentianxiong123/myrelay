import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult } from "../make.ts";

/**
 * Google Programmable Search Engine（自定义搜索引擎）。
 * 免费额度：100 次/天，需 API key + 引擎 ID（cx）。
 * key 与 cx 都来自实例：apiKey = Google API key，实例额外字段 cx = 引擎 ID。
 */
async function googlePseSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  if (!ctx.apiKey) throw new Error("google-pse: missing apiKey");
  const cx = String(ctx.extra?.cx ?? "").trim();
  if (!cx) throw new Error("google-pse: missing cx (搜索引擎 ID)");
  const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(ctx.apiKey)}&cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(query)}&num=${Math.min(maxResults, 10)}`;
  const r = await netFetch(url, { method: "GET" }, ctx.egress.proxy || "", {
    strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const data: any = await r.response.json();
  if (!r.response.ok) throw new Error(`google-pse: ${r.response.status} ${JSON.stringify(data).slice(0, 160)}`);
  const items = Array.isArray(data?.items) ? data.items : [];
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult( {
      title: item.title, url: item.link, snippet: item.snippet || "",
      image_url: item.pagemap?.cse_image?.[0]?.src ?? item.pagemap?.cse_thumbnail?.[0]?.src ?? null,
    }, i)),
    totalResults: typeof data?.searchInformation?.totalResults === "string"
      ? Number(data.searchInformation.totalResults) : (data?.searchInformation?.totalResults ?? null),
  };
}

export const googlePse: SearchProvider = {
  id: "google-pse",
  label: "Google PSE",
  keyUrl: "https://programmablesearchengine.google.com/",
  help: "免费额度 100 次/天，需 API key + 搜索引擎 ID（cx，填在实例的 cx 字段）。",
  search: googlePseSearch,
};