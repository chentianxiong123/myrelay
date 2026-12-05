import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult, stripTags, unwrapGoogleUrl } from "../make.ts";

/**
 * SearXNG 公共实例（免 key）。默认清单可按配置覆盖：
 * 实例的额外字段 instances（逗号分隔），或 config.json 的 searchProviders.searxng.instances。
 * 公共实例现状：多数被 429 限流或 JS/Anubis 反爬挡住。按顺序轮换，跳过失败/空结果；
 * 稳定用法是填自建/可信实例（JSON format=json 或 HTML 均可解析）。
 */
const DEFAULT_INSTANCES = [
  "https://searx.be",
  "https://search.inetol.net",
  "https://paulgo.io",
  "https://priv.au",
  "https://searx.tiekoetter.com",
  "https://search.rhscz.eu",
  "https://searxng.world",
];

/** 反爬/挑战页特征（searx.be 的 JS 验证、inetol 的 Anubis 安全检查等） */
function isChallengePage(html: string): boolean {
  const head = html.slice(0, 2000).toLowerCase();
  return head.includes("verifying your browser") || head.includes("security check")
    || head.includes("antibot") || head.includes("just a moment");
}

const SEARX_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function instanceList(ctx: SearchCtx): string[] {
  const fromCfg = ctx.extra?.instances;
  if (Array.isArray(fromCfg)) {
    const list = fromCfg.map(v => String(v).trim().replace(/\/+$/, "")).filter(Boolean);
    if (list.length) return list;
  }
  return DEFAULT_INSTANCES;
}

async function searxSearch(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome> {
  let lastErr = "";
  for (const base of instanceList(ctx)) {
    try {
      // 先试 JSON（不少公共实例禁用了 format=json，会回 HTML）
      const r = await netFetch(`${base}/search?q=${encodeURIComponent(query)}&format=json&pageno=1`, {
        method: "GET", headers: { "user-agent": SEARX_UA, "accept": "application/json" },
      }, ctx.egress.proxy || "", {
        strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
      });
      if (r.response.ok) {
        const ct = r.response.headers.get("content-type") ?? "";
        if (ct.includes("json")) {
          const data = await r.response.json();
          const out = parseSearxJson(data, maxResults);
          if (out.results.length) return out;
        }
      }
      // 退化：HTML 解析
      const h = await netFetch(`${base}/search?q=${encodeURIComponent(query)}`, {
        method: "GET", headers: { "user-agent": SEARX_UA },
      }, ctx.egress.proxy || "", {
        strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
      });
      if (h.response.ok) {
        const html = await h.response.text();
        if (isChallengePage(html)) { lastErr = `${base}: antibot challenge`; continue; }
        const out = parseSearxHtml(html, maxResults);
        if (out.results.length) return out;
      }
      lastErr = `${base}: ${r.response.status || h.response.status}`;
    } catch (e) {
      lastErr = `${base}: ${String(e).slice(0, 80)}`;
    }
  }
  throw new Error(`searxng: all instances failed (${lastErr})`);
}

function parseSearxJson(data: any, maxResults: number): SearchOutcome {
  const items = Array.isArray(data?.results) ? data.results : [];
  return {
    results: items.slice(0, maxResults).map((item: any, i: number) => makeResult( {
      title: item.title, url: unwrapGoogleUrl(item.url),
      snippet: item.content || item.snippet || "",
      published_at: item.publishedDate || item.published_date || null,
      source_type: Array.isArray(item.engines) ? item.engines.join(", ") : item.engine || null,
      image_url: item.thumbnail || item.img_src || null,
    }, i)),
    totalResults: null,
  };
}

function parseSearxHtml(html: string, maxResults: number): SearchOutcome {
  const out: Array<{ title: string; url: string; snippet: string }> = [];
  const blockRe = /<article[^>]+class="[^"]*result[^"]*"[^>]*>([\s\S]*?)<\/article>/g;
  let b: RegExpExecArray | null;
  while ((b = blockRe.exec(html)) && out.length < maxResults) {
    const a = /<h3[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b[1]);
    if (!a) continue;
    const p = /<p[^>]+class="[^"]*content[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(b[1]);
    out.push({ title: stripTags(a[2]), url: unwrapGoogleUrl(a[1]), snippet: p ? stripTags(p[1]) : "" });
  }
  return { results: out.map((r, i) => makeResult( r, i)), totalResults: null };
}

export const searxng: SearchProvider = {
  id: "searxng",
  label: "SearXNG",
  noAuth: true,
  help: "免 key，轮换公共 SearXNG 实例（2026-12 实测：429/Anubis/Turnstile 全挡死，基本不可用）；稳的路是自建 Docker 或在实例 instances 填可信实例。",
  search: searxSearch,
};