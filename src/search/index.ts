/**
 * 搜索供应商注册表：单端口 /v1/search 的 provider 参数从这里查。
 * 每家实现 SearchProvider（自己的请求 + normalizer），对外只暴露统一 SearchResult。
 */
import type { SearchProvider } from "./types.ts";
import { duckduckgo } from "./providers/duckduckgo.ts";
import { bing } from "./providers/bing.ts";
import { searxng } from "./providers/searxng.ts";
import { brave } from "./providers/brave.ts";
import { tavily } from "./providers/tavily.ts";
import { exa } from "./providers/exa.ts";
import { serper } from "./providers/serper.ts";
import { googlePse } from "./providers/google-pse.ts";
import { firecrawl } from "./providers/firecrawl.ts";
import { diffbot } from "./providers/diffbot.ts";
import { parallel } from "./providers/parallel.ts";

export const SEARCH_PROVIDERS: Record<string, SearchProvider> = {
  duckduckgo, bing, searxng,
  "brave-search": brave, tavily, exa, serper, "google-pse": googlePse,
  firecrawl, diffbot, parallel,
};

export function getSearchProvider(id: string): SearchProvider | undefined {
  return SEARCH_PROVIDERS[id];
}

export function isSearchProvider(id: string): boolean {
  return id in SEARCH_PROVIDERS;
}

/** 面板/ Models 用：全量供应商清单 */
export function searchProviderList(): SearchProvider[] {
  return Object.values(SEARCH_PROVIDERS);
}

export type { SearchProvider, SearchResult, SearchOutcome, SearchCtx, Egress } from "./types.ts";