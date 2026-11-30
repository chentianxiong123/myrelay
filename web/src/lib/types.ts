// myrelay 面板数据模型（对接后端 /api/*）

export interface StatsSummary {
  total_requests: number;
  success_requests: number;
  failed_requests: number;
  success_rate: number;
  avg_duration_ms: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_read_tokens: number;
}

export interface ProviderStat {
  name: string;
  requests: number;
  success: number;
  failed: number;
  avg_duration_ms: number;
}

export interface TrendPoint {
  time: string;
  requests: number;
  success: number;
  failed: number;
}

export interface RequestLog {
  id: number;
  time: string;
  model: string;
  provider: string;
  route: string;
  status: number;
  durationMs: number;
  session: string;
  via: string;
  stream: boolean;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  error?: string;
}

export interface Connection {
  id: string;
  name?: string;
  isActive?: boolean;
  auth?: { type: "public" | "key"; apiKey?: string };
  sessionSeed?: string;
  egress?: { type: "direct" | "proxy"; proxyUrl?: string; noProxy?: string; strictProxy?: boolean };
  models?: string[];
  weight?: number;
}

export interface RouteConfig {
  strategy: "round-robin" | "random" | "sticky" | "health";
  cooldownMs?: number;
  connections: Connection[];
}

export interface ConfigResponse {
  proxy: RouteConfig;
  models: Array<{ id: string; object: string; owned_by: string }>;
}
