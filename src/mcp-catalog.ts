/**
 * 渐进式 MCP 搜索工具目录。
 *
 * 第一层（tools/list 里暴露）：10 个轻量「目录条目」+ 1 个 get_tool_schema。
 * 调用方先看目录，选中后用 get_tool_schema(tool) 拉该工具的完整 schema + 原生字段说明
 * （包括各家免费层、key 要求、专属参数、原生返回字段），再真正调用。
 *
 * 这样：
 * - 常驻上下文只放目录（名称+一句话），不放每家完整 schema（省 token）
 * - 完整元数据按需索取，不用「字段目录→再索取字段」那种净亏的中间往返
 * - 每个工具以「一个供应商 = 一个 MCP 工具」暴露，而非一个 search + provider 参数
 */

export interface SearchToolCatalogEntry {
  /** MCP 工具名 */
  name: string;
  /** 目录里的一句话说明（不暴露完整参数） */
  summary: string;
  /** 完整元数据（只在 get_tool_schema 时返回） */
  detail: {
    description: string;
    inputSchema: Record<string, unknown>;
    /** 该供应商原生返回字段（归一化时保留的） */
    nativeFields: string[];
    /** 免费额度/认证说明 */
    quota: string;
    keyUrl?: string;
    noAuth: boolean;
  };
}

/** 公共查询参数（每个搜索工具都有） */
const common = {
  query: { type: "string", description: "搜索词" },
  max_results: { type: "number", description: "结果数 1-10，默认 5" },
};
const commonRequired = ["query"];

export const SEARCH_TOOL_CATALOG: SearchToolCatalogEntry[] = [
  {
    name: "search_duckduckgo",
    summary: "DuckDuckGo 匿名 HTML 搜索，免 key，免额度；每条返回 title/url/snippet。",
    detail: {
      description: "DuckDuckGo 匿名搜索（两步 cookie 流程），免密钥无限量。返回统一 SearchResult：title/url/snippet/position 等。",
      inputSchema: { type: "object", properties: { ...common }, required: commonRequired },
      nativeFields: ["title", "url", "snippet", "position", "display_url"],
      quota: "无限（匿名 HTML）", noAuth: true,
    },
  },
  {
    name: "search_bing",
    summary: "Bing 匿名 HTML 搜索，免 key，大陆 cn.bing.com 直连可用；相关性一般。",
    detail: {
      description: "Bing 搜索（HTML 解析）。有代理时走 www.bing.com，无代理走 cn.bing.com。",
      inputSchema: { type: "object", properties: { ...common }, required: commonRequired },
      nativeFields: ["title", "url", "snippet", "position", "display_url"],
      quota: "无限（匿名 HTML）", noAuth: true,
    },
  },
  {
    name: "search_firecrawl",
    summary: "Firecrawl keyless 搜索（每 IP 每日限额，0 点 UTC 重置）；返回 description/highlights。",
    detail: {
      description: "Firecrawl v2 search，keyless 免注册（完全不带 Authorization 头）；有 fc- key 可提额。",
      inputSchema: { type: "object", properties: { ...common }, required: commonRequired },
      nativeFields: ["title", "url", "snippet", "description", "highlights", "position"],
      quota: "keyless 每 IP 每日限额（服务端黑箱，429=超限）", keyUrl: "https://firecrawl.dev/", noAuth: true,
    },
  },
  {
    name: "search_searxng",
    summary: "SearXNG 元搜索，双 feed 自动拉取活跃公共实例（429 多），当前项目已停用。",
    detail: {
      description: "SearXNG 元搜索：实例池来自 searx.space 注册表 + alex.envs.net 未登记清单，6h 缓存打散轮换；先试 JSON 再降级 HTML。当前实例已停用，启用后可用。",
      inputSchema: { type: "object", properties: { ...common, instances: { type: "string", description: "覆盖默认实例池（逗号分隔，可选）" } }, required: commonRequired },
      nativeFields: ["title", "url", "snippet", "content", "publishedDate", "engines", "thumbnail", "position"],
      quota: "公共实例 429 频繁，自建无限", noAuth: true,
    },
  },
  {
    name: "search_serper",
    summary: "Serper（Google 结果 JSON），需 key，注册送 2500 次（一次性）；支持 news。",
    detail: {
      description: "Serper Google Search API（X-API-KEY）。search_type=news 时走 /news 端点。",
      inputSchema: { type: "object", properties: { ...common, search_type: { type: "string", enum: ["web", "news"], description: "web（默认）/ news" } }, required: commonRequired },
      nativeFields: ["title", "url", "snippet", "date", "position", "totalResults"],
      quota: "注册送 2500 次（一次性）", keyUrl: "https://serper.dev/", noAuth: false,
    },
  },
  {
    name: "search_brave",
    summary: "Brave 独立索引搜索，需 key（绑卡），免费 $5/月约 1000 次；返回 favicon/age。",
    detail: {
      description: "Brave Search API（X-Subscription-Token），独立网页索引。",
      inputSchema: { type: "object", properties: { ...common }, required: commonRequired },
      nativeFields: ["title", "url", "description", "page_age", "favicon", "totalCount", "position"],
      quota: "$5/月（需绑卡）", keyUrl: "https://brave.com/search/api/", noAuth: false,
    },
  },
  {
    name: "search_tavily",
    summary: "Tavily（agent 优化搜索），免 key（keyless 限速）或填 key 1000 credits/月；支持 answer/深度/域名过滤。",
    detail: {
      description: "Tavily Search。无 key 带 X-Tavily-Access-Mode: keyless（免费限速、响应同 schema）；有 key 用 Bearer（1000 credits/月）。支持 include_answer、search_depth=advanced、域名黑白名单、topic=news。",
      inputSchema: {
        type: "object",
        properties: {
          ...common,
          include_answer: { type: "boolean", description: "返回直接回答（answer 字段）" },
          search_depth: { type: "string", enum: ["basic", "advanced"], description: "advanced 更准但 2 credits/次" },
          include_domains: { type: "string", description: "限定域名（逗号分隔）" },
          exclude_domains: { type: "string", description: "排除域名（逗号分隔）" },
          topic: { type: "string", enum: ["general", "news"], description: "general（默认）/ news" },
        },
        required: commonRequired,
      },
      nativeFields: ["title", "url", "content", "score", "published_date", "answer", "position"],
      quota: "keyless 免费限速；有 key 1000 credits/月（basic 1 / advanced 2 credits）", keyUrl: "https://tavily.com/", noAuth: true,
    },
  },
  {
    name: "search_exa",
    summary: "Exa 神经/语义搜索，免 key（匿名 MCP 限速）或填 key 送 $10 + $10/月；返回全文/highlights/author。",
    detail: {
      description: "Exa。无 key 走匿名 MCP（mcp.exa.ai/mcp 的 web_search_exa，免费限速）；有 key 走 REST（x-api-key，type=neural 语义搜索、contents.text 抓全文）。",
      inputSchema: {
        type: "object",
        properties: {
          ...common,
          type: { type: "string", enum: ["auto", "neural", "keyword"], description: "neural=语义搜索" },
          include_domains: { type: "string", description: "限定域名（逗号分隔）" },
          exclude_domains: { type: "string", description: "排除域名（逗号分隔）" },
          category: { type: "string", enum: ["company", "research paper", "news", "pdf", "github", "tweet"], description: "内容类别过滤" },
        },
        required: commonRequired,
      },
      nativeFields: ["title", "url", "text", "highlights", "score", "publishedDate", "favicon", "author", "image", "position"],
      quota: "匿名 MCP 免费限速；有 key 送 $10 + $10/月免卡", keyUrl: "https://exa.ai/", noAuth: true,
    },
  },
  {
    name: "search_google_pse",
    summary: "Google 自定义搜索（PSE），已停止新注册且 2027-01 关停——列出仅供目录完整。",
    detail: {
      description: "Google Programmable Search Engine（key + cx）。注意：新用户已无法注册，服务 2027-01-01 关停，不建议新接。",
      inputSchema: { type: "object", properties: { ...common }, required: commonRequired },
      nativeFields: ["title", "url", "snippet", "pagemap", "totalResults", "position"],
      quota: "100 次/天（已停注册）", keyUrl: "https://programmablesearchengine.google.com/", noAuth: false,
    },
  },
  {
    name: "search_diffbot",
    summary: "Diffbot 独立爬取索引（>150TB），需 token，10000 credits/月免卡；支持 after:/site: 操作符。",
    detail: {
      description: "Diffbot Web Search（Bearer），自有索引非转卖 Google。DQL 操作符 after:/before:/site:/url:。",
      inputSchema: { type: "object", properties: { ...common }, required: commonRequired },
      nativeFields: ["title", "url", "content", "score", "date", "position"],
      quota: "10000 credits/月免卡，60 QPM", keyUrl: "https://www.diffbot.com/pricing", noAuth: false,
    },
  },
  {
    name: "search_parallel",
    summary: "Parallel 免 key 公共 MCP 搜索（自带索引 + 长摘录，匿名限流）；支持 objective / search_queries。",
    detail: {
      description: "调用 search.parallel.ai/mcp 的 web_search：先 initialize 取会话，再 tools/call；objective=检索目标，search_queries=3-6 词关键词（最多 5 条）。带 x-api-key 走付费层提额。",
      inputSchema: { type: "object", properties: { ...common, objective: { type: "string", description: "自然语言检索目标" }, search_queries: { type: "array", items: { type: "string" }, description: "3-6 词关键词查询，最多 5 条" } }, required: commonRequired },
      nativeFields: ["title", "url", "snippet", "excerpts", "publish_date", "search_id", "position"],
      quota: "公共 MCP 匿名免费层（突发 429；有 x-api-key 提额）", keyUrl: "https://parallel.ai/", noAuth: true,
    },
  },
];

export function catalogSummary(): string {
  return SEARCH_TOOL_CATALOG.map(t => `- ${t.name}: ${t.summary}`).join("\n");
}

export function catalogDetail(name: string): SearchToolCatalogEntry | undefined {
  return SEARCH_TOOL_CATALOG.find(t => t.name === name);
}

/**
 * 一步式：把该工具的完整能力元数据内嵌进 description，
 * 让 MCP 客户端一次 tools/list 就拿到全部信息，无需再调 get_tool_schema。
 */
export function catalogToolDescription(entry: SearchToolCatalogEntry): string {
  const d = entry.detail;
  const lines = [
    entry.summary,
    `【能力】${d.description}`,
    `【额度】${d.quota}${d.keyUrl ? `（密钥：${d.keyUrl}）` : "（免密钥）"}`,
    `【原生字段】${d.nativeFields.join("、")}`,
  ];
  return lines.join("\n");
}
