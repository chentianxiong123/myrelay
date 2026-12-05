import { netFetch } from "../../net.ts";
import type { SearchProvider, SearchOutcome, SearchCtx } from "../types.ts";
import { makeResult, stripTags, unwrapGoogleUrl } from "../make.ts";

/**
 * SearXNG 实例来源 = 无限：
 * searx.space 的 data/instances.json 是自更新的机器可读注册表（实例自助 PR 登记，每天刷新），
 * 按 TLS 等级 + 月在线率过滤后取前 40、打散轮换。这就是"无限来源"——清单自己会长大，
 * 每次拉最新的，缓存 6h。优先级：用户实例（extra.instances）> 注册表 > 兜底清单。
 * 2026-12 实测：注册表绝大多数实例被 429/反爬挡住，自建才是稳路。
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

let registryCache: { at: number; urls: string[] } | null = null;
const REGISTRY_TTL_MS = 6 * 3600 * 1000;
const REGISTRY_URL = "https://searx.space/data/instances.json";
const REGISTRY_TOP_N = 40;

/** 从 searx.space 注册表拉活跃实例（失败/空返回空数组，调用方回落兜底清单） */
async function fetchRegistry(ctx: SearchCtx): Promise<string[]> {
  if (registryCache && Date.now() - registryCache.at < REGISTRY_TTL_MS) return registryCache.urls;
  try {
    const r = await netFetch(REGISTRY_URL, {
      method: "GET", headers: { "accept": "application/json", "user-agent": SEARX_UA },
    }, ctx.egress.proxy || "", {
      strictProxy: ctx.egress.strictProxy, noProxy: ctx.egress.noProxy, ipFamily: ctx.egress.ipFamily,
    });
    if (!r.response.ok) return [];
    const ct = r.response.headers.get("content-type") ?? "";
    if (!ct.includes("json")) return [];
    const data: any = await r.response.json();
    const instances = data?.instances;
    if (!instances || typeof instances !== "object") return [];
    const rows: Array<{ u: string; score: number }> = [];
    for (const [url, meta] of Object.entries<any>(instances)) {
      if (!meta || meta.network_type !== "normal") continue;
      const http = meta.http || {};
      if (http.status_code !== 200) continue;
      const up = (meta.uptime || {}).uptimeMonth || 0;
      if (up < 95) continue;                        // 月在线率 <95% 不要
      const grade = String(http.grade || "").toUpperCase();
      const gs = grade === "A+" ? 4 : grade === "A" ? 3 : grade === "B" ? 2 : grade === "C" ? 1 : 0;
      if (gs < 2) continue;                         // TLS C/D 不要
      rows.push({ u: url.replace(/\/+$/, ""), score: gs * 100 + up });
    }
    rows.sort((a, b) => b.score - a.score);
    const urls = rows.slice(0, REGISTRY_TOP_N).map(x => x.u);
    if (urls.length) { registryCache = { at: Date.now(), urls }; return urls; }
  } catch { /* 注册表不可达 → 兜底 */ }
  return [];
}

/** 打散（Fisher-Yates），避免所有请求都先打第一名 */
function shuffle(list: string[]): string[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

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
  // 用户显式实例优先；否则=注册表（无限来源，6h 缓存）；注册表挂了才用兜底清单
  const userList = Array.isArray(ctx.extra?.instances)
    ? ctx.extra.instances.map((v: unknown) => String(v).trim().replace(/\/+$/, "")).filter(Boolean)
    : [];
  const registry = userList.length ? [] : await fetchRegistry(ctx);
  const pool = userList.length ? userList : registry.length ? shuffle(registry) : DEFAULT_INSTANCES;
  for (const base of pool) {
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
  help: "免 key；实例池自动从 searx.space 注册表拉取（无限来源，6h 缓存、按 TLS 等级+在线率过滤、打散轮换）。2026-12 实测公共实例 429/反爬全挡死，稳的路是自建 Docker 或在实例 instances 填可信实例。",
  search: searxSearch,
};