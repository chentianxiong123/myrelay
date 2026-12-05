import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult } from "../make.ts";

/**
 * Diffbot Web Search（独立爬取的 >150TB 索引，非 Google 转卖）。
 * POST llm.diffbot.com/api/v1/web_search，Authorization: Bearer <token>，body {text:[query], size}。
 * 免费 token：10,000 credits/月、60 QPM、无需绑卡；查询支持 after:/before:/site:/url: 操作符。
 * 返回 search_results[]：{score, pageUrl, title, content(高亮片段), date(RFC1123)}
 */
async function diffbotSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  if (!ctx.apiKey) throw new Error("diffbot: missing apiKey");
  const r = await netFetch("https://llm.diffbot.com/api/v1/web_search", {
    method: "POST",
    headers: { "content-type": "application/json", "accept": "application/json", "authorization": `Bearer ${ctx.apiKey}` },
    body: JSON.stringify({ text: [query], size: Math.min(maxResults, 10) }),
  }, ctx.egress.proxy || "", {
    strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const data: any = await r.response.json();
  if (!r.response.ok) throw new Error(`diffbot: ${r.response.status} ${JSON.stringify(data).slice(0, 160)}`);
  const items = Array.isArray(data?.search_results) ? data.search_results : [];
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult({
      title: item.title, url: item.pageUrl, snippet: item.content || "",
      score: item.score, published_at: item.date || null,
    }, i)),
    totalResults: null,
  };
}

export const diffbot: SearchProvider = {
  id: "diffbot",
  label: "Diffbot",
  keyUrl: "https://www.diffbot.com/pricing",
  help: "独立爬取索引（>150TB，英文为主），免费 token 10,000 credits/月免绑卡；1 credit/次查询。",
  search: diffbotSearch,
};