import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult } from "../make.ts";

/**
 * Firecrawl Search（v2）。
 * Keyless：不带任何 Authorization 头即可用（每 IP 每日限额，429 = 超限，0 点 UTC 重置）。
 * 注意：空 Bearer（Authorization: Bearer 后面没东西）会被 401 拒，必须是完全不带这个头。
 * 有 key（fc- 开头）时自动带 Authorization: Bearer，限额更高；key 也接受。
 * 返回 data.web[]：{url, title, description, highlights?}
 */
async function firecrawlSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  const headers: Record<string, string> = { "content-type": "application/json", "accept": "application/json" };
  if (ctx.apiKey) headers["authorization"] = `Bearer ${ctx.apiKey}`;
  const r = await netFetch("https://api.firecrawl.dev/v2/search", {
    method: "POST", headers,
    body: JSON.stringify({ query, limit: Math.min(maxResults, 20) }),
  }, ctx.egress.proxy || "", {
    strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const data: any = await r.response.json();
  if (!r.response.ok) throw new Error(`firecrawl: ${r.response.status} ${JSON.stringify(data).slice(0, 160)}`);
  const items = Array.isArray(data?.data?.web) ? data.data.web : [];
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult({
      title: item.title, url: item.url,
      snippet: item.description || (Array.isArray(item.highlights) ? item.highlights.join(" … ") : ""),
    }, i)),
    totalResults: null,
  };
}

export const firecrawl: SearchProvider = {
  id: "firecrawl",
  label: "Firecrawl",
  noAuth: true,
  keyUrl: "https://firecrawl.dev/",
  help: "免 key 免注册（每 IP 每日限额，0 点 UTC 重置）；有 fc- key 时填上限额更高。返回 title/description/highlights。",
  search: firecrawlSearch,
};