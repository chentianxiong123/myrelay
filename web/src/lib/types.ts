// myrelay 面板数据模型（对标 cpa，精简：只统计成功/失败）

export interface StatsSummary {
  total_requests: number;
  success_count: number;
  error_count: number;
  success_rate: number;
}

export interface RouteStat {
  route: string;
  requests: number;
  success: number;
  errors: number;
}

export interface RequestLog {
  id: number;
  time: string;
  model: string;
  route: string;
  status: number;
  durationMs: number;
  error?: string;
}

export interface ProxyPool {
  id: string;
  name?: string;
  proxyUrl: string;
  noProxy?: string;
  isActive?: boolean;
  strictProxy?: boolean;
  testStatus?: string;
  lastTestedAt?: string;
}

export interface Connection {
  id: string;
  name?: string;
  isActive?: boolean;
  auth?: { type: "public" | "key"; apiKey?: string };
  sessionSeed?: string;
  egress?: { type: "direct" | "proxy"; poolId?: string; proxyUrl?: string; noProxy?: string; strictProxy?: boolean };
  models?: string[];
  weight?: number;
}

export interface RouteConfig {
  strategy: "round-robin" | "random" | "sticky" | "health";
  cooldownMs?: number;
  pools?: ProxyPool[];
  connections: Connection[];
}

export interface ConfigResponse {
  proxy: RouteConfig;
  models: Array<{ id: string; object: string; owned_by: string }>;
}
