/**
 * 搜索供应商统一数据模型（对齐 9router：provider 即 model，单端口 /v1/search）。
 * 每个供应商把自己的响应 normalize 成 SearchResult，客户端只面对一种格式。
 */

/** 出口参数（与实例 egress 一致；proxy 为空 = 直连） */
export interface Egress {
  proxy?: string;
  ipFamily?: "auto" | "ipv4" | "ipv6";
  noProxy?: string;
}

/** 归一化后的单条结果 */
export interface SearchResult {
  title: string;
  url: string;
  /** 去掉协议/www 的展示用域名+路径 */
  display_url: string;
  snippet: string;
  position: number;
  published_at: string | null;
  favicon_url?: string | null;
  score?: number | null;
  source_type?: string | null;
  image_url?: string | null;
}

export interface SearchOutcome {
  results: SearchResult[];
  totalResults: number | null;
  /** 供应商原生增值字段（如 Tavily include_answer 的直接回答），按需返回，不进每条结果 */
  answer?: string | null;
  /** 该供应商原始响应字段（渐进式暴露：get_tool_schema 里声明的 nativeFields 对应值） */
  raw?: Record<string, unknown>;
}

/** 一次搜索的上下文：出口 + 凭证（来自所选实例） */
export interface SearchCtx {
  egress: Egress;
  /** 该实例的 apiKey（免密钥供应商忽略） */
  apiKey: string;
  /** 实例上的额外字段（如 google-pse 的 cx） */
  extra?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface SearchProvider {
  /** 供应商 id（= /v1/search 的 provider 参数 = 实例的 template 名） */
  id: string;
  label: string;
  /** 免密钥（匿名/自抓） */
  noAuth?: boolean;
  /** 免 key 也能用，但可填 key 提额 */
  optionalKey?: boolean;
  /** 获取密钥的页面（面板展示） */
  keyUrl?: string;
  /** 面板上的说明 */
  help?: string;
  search(query: string, maxResults: number, ctx: SearchCtx): Promise<SearchOutcome>;
}