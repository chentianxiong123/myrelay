import { netFetch } from "./net.ts";

/** 规范化搜索结果（各后端统一成这个形状） */
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** 出口参数（与实例 egress 一致） */
export interface Egress {
  proxy?: string;
  ipFamily?: "auto" | "ipv4" | "ipv6";
  strictProxy?: boolean;
  noProxy?: string;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ").replace(/&#x2F;/g, "/");
}

const DDG_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/**
 * DuckDuckGo 匿名免费搜索（无 key）。
 * DDG 反爬：第一步 POST /html/ 返回 202 但种 cookie；第二步带 cookie 再 POST 才出结果。
 * 走 netFetch 出口（proxy/ipFamily），不泄 IP。
 */
export async function searchDuckDuckGo(
  query: string,
  egress: Egress,
  maxResults = 5,
): Promise<SearchResult[]> {
  const url = "https://html.duckduckgo.com/html/";
  const base: Record<string, string> = {
    "user-agent": DDG_UA,
    "accept-language": "en-US,en;q=0.9",
    "content-type": "application/x-www-form-urlencoded",
  };
  // 1) 拿 cookie（202 挑战也种 cookie）
  const r1 = await netFetch(url, {
    method: "POST", headers: base, body: `q=${encodeURIComponent(query)}`,
  }, egress.proxy || "", { strictProxy: egress.strictProxy, noProxy: egress.noProxy, ipFamily: egress.ipFamily });
  const cookie = (r1.response.headers.get("set-cookie") ?? "").split(";")[0];
  // 2) 带 cookie 拿结果
  const r2 = await netFetch(url, {
    method: "POST",
    headers: { ...base, ...(cookie ? { cookie } : {}) },
    body: `q=${encodeURIComponent(query)}`,
  }, egress.proxy || "", { strictProxy: egress.strictProxy, noProxy: egress.noProxy, ipFamily: egress.ipFamily });
  const html = await r2.response.text();
  return parseDuckDuckGo(html, maxResults);
}

function parseDuckDuckGo(html: string, maxResults: number): SearchResult[] {
  const out: SearchResult[] = [];
  // 标题 + 链接（result__a）
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && out.length < maxResults) {
    const url = decodeEntities(m[1]);
    const title = decodeEntities(m[2].replace(/<[^>]+>/g, "").trim());
    if (!url || !title) continue;
    out.push({ title, url, snippet: "" });
  }
  // 摘要（result__snippet），按顺序对齐
  const snippets: string[] = [];
  const re2 = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  let m2: RegExpExecArray | null;
  while ((m2 = re2.exec(html)) && snippets.length < maxResults) {
    snippets.push(decodeEntities(m2[1].replace(/<[^>]+>/g, "").trim()));
  }
  return out.map((r, i) => ({ ...r, snippet: snippets[i] ?? "" }));
}
