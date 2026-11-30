// myrelay 面板数据模型（精简：每个 provider 独立，不搞全局抽象）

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

/** 一个上游 provider（opencode / 未来的 workbuddy、qoder ...） */
export interface ProviderInfo {
  name: string;
  kind: string;
  upstream: string;
  models: string[];
  /** 它自己的出口代理（空=直连） */
  proxy: string;
  /** 脱敏后的 api key */
  apiKey: string;
}

export interface ConfigResponse {
  providers: ProviderInfo[];
  models: Array<{ id: string; object: string; owned_by: string }>;
}
