import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult, stripTags } from "../make.ts";

const BING_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/**
 * Bing 匿名搜索（无 key）：抓 HTML，解析 b_algo 结果块。
 * 大陆可直连（cn.bing.com 更稳），也可走代理池出口。
 */
async function bingSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  const host = ctx.egress.proxy ? "www.bing.com" : "cn.bing.com";
  const url = `https://${host}/search?q=${encodeURIComponent(query)}&count=${Math.min(maxResults * 2, 30)}&setlang=zh-hans`;
  const r = await netFetch(url, {
    method: "GET",
    headers: { "user-agent": BING_UA, "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" },
  }, ctx.egress.proxy || "", {
    strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
  });
  const html = await r.response.text();
  return parseBing(html, maxResults);
}

function parseBing(html: string, maxResults: number): SearchOutcome {
  const out: Array<{ title: string; url: string; snippet: string }> = [];
  // 每个结果是一个 <li class="b_algo">…</li> 块
  const blockRe = /<li[^>]+class="[^"]*b_algo[^"]*"[^>]*>([\s\S]*?)<\/li>/g;
  let b: RegExpExecArray | null;
  while ((b = blockRe.exec(html)) && out.length < maxResults) {
    const block = b[1];
    const h2 = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!h2) continue;
    const url = h2[1];
    const title = stripTags(h2[2]);
    if (!url || !title || url.startsWith("javascript:")) continue;
    // 摘要：优先 b_lineclamp 段落，退化为段落文本
    const snip = /<p[^>]+class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(block)
      ?? /<p[^>]*>([\s\S]*?)<\/p>/.exec(block);
    out.push({ title, url, snippet: snip ? stripTags(snip[1]) : "" });
  }
  return {
    results: out.map((r, i) => makeResult( r, i)),
    totalResults: null,
  };
}

export const bing: SearchProvider = {
  id: "bing",
  label: "Bing",
  noAuth: true,
  help: "匿名免费，大陆可直连（cn.bing.com），也可配代理池。HTML 解析，反爬时会抽空。",
  search: bingSearch,
};