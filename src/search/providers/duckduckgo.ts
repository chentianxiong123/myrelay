import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { decodeEntities, makeResult } from "../make.ts";

const DDG_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/**
 * DuckDuckGo 匿名免费搜索（无 key）。
 * DDG 反爬：第一步 POST /html/ 返回 202 但种 cookie；第二步带 cookie 再 POST 才出结果。
 * 走 netFetch 出口（proxy/ipFamily），不泄 IP。
 */
async function ddgSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  const url = "https://html.duckduckgo.com/html/";
  const base: Record<string, string> = {
    "user-agent": DDG_UA,
    "accept-language": "en-US,en;q=0.9",
    "content-type": "application/x-www-form-urlencoded",
  };
  const opts = { strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily };
  const body = `q=${encodeURIComponent(query)}`;
  // 1) 拿 cookie（202 挑战也种 cookie）
  const r1 = await netFetch(url, { method: "POST", headers: base, body }, ctx.egress.proxy || "", opts);
  const cookie = (r1.response.headers.get("set-cookie") ?? "").split(";")[0];
  // 2) 带 cookie 拿结果
  const r2 = await netFetch(url, {
    method: "POST", headers: { ...base, ...(cookie ? { cookie } : {}) }, body,
  }, ctx.egress.proxy || "", opts);
  const html = await r2.response.text();
  return parseDuckDuckGo(html, maxResults);
}

function parseDuckDuckGo(html: string, maxResults: number): SearchOutcome {
  const out: Array<{ title: string; url: string; snippet: string }> = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && out.length < maxResults) {
    const url = decodeEntities(m[1]);
    const title = decodeEntities(m[2].replace(/<[^>]+>/g, "").trim());
    if (!url || !title) continue;
    out.push({ title, url, snippet: "" });
  }
  const snippets: string[] = [];
  const re2 = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  let m2: RegExpExecArray | null;
  while ((m2 = re2.exec(html)) && snippets.length < maxResults) {
    snippets.push(decodeEntities(m2[1].replace(/<[^>]+>/g, "").trim()));
  }
  return {
    results: out.map((r, i) => makeResult( { ...r, snippet: snippets[i] ?? "" }, i)),
    totalResults: null,
  };
}

export const duckduckgo: SearchProvider = {
  id: "duckduckgo",
  label: "DuckDuckGo",
  noAuth: true,
  help: "匿名免费，HTML 两步 cookie 流程；大陆直连会被拒，实例请配代理池出口。",
  search: ddgSearch,
};