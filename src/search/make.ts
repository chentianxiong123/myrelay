import type { SearchResult } from "./types.ts";

/** HTML 实体解码（覆盖常见；数字实体按十进制/十六进制通用处理） */
export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&/g, "&").replace(/</g, "<").replace(/>/g, ">")
    .replace(/"/g, '"').replace(/'|'/g, "'").replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ").replace(/&ensp;/g, " ").replace(/&emsp;/g, " ")
    .replace(/&middot;/g, "·").replace(/&bull;/g, "•").replace(/&ndash;/g, "–")
    .replace(/&mdash;/g, "—").replace(/&hellip;/g, "…").replace(/&trade;/g, "™")
    .replace(/&copy;/g, "©").replace(/&reg;/g, "®").replace(/&laquo;/g, "«").replace(/&raquo;/g, "»");
}

/** 去 HTML 标签 + 解码实体 + 压空白 */
export function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** 展示用短地址：去协议/www/查询串 */
export function displayUrl(u: string): string {
  if (!u) return "";
  return u.replace(/^https?:\/\/(www\.)?/, "").split("?")[0];
}

/** 构造统一 SearchResult（对齐 9router makeResult） */
export function makeResult(
  item: {
    title?: string; url?: string; snippet?: string; published_at?: string | null;
    favicon_url?: string | null; score?: number | null;
    source_type?: string | null; image_url?: string | null; author?: string | null;
  },
  idx: number,
): SearchResult {
  const url = item.url || "";
  return {
    title: (item.title || "").trim(),
    url,
    display_url: displayUrl(url),
    snippet: (item.snippet || "").trim(),
    position: idx + 1,
    published_at: item.published_at ?? null,
    favicon_url: item.favicon_url ?? null,
    score: typeof item.score === "number" ? item.score : null,
    source_type: item.source_type ?? null,
    image_url: item.image_url ?? null,
  };
}

/** google 跳转链接解包（/url?q= 形式） */
export function unwrapGoogleUrl(u: string): string {
  if (!u) return u;
  try {
    const abs = new URL(u, "https://example.com");
    if (abs.pathname === "/url" && abs.searchParams.get("q")) return abs.searchParams.get("q")!;
  } catch { /* ignore */ }
  return u;
}