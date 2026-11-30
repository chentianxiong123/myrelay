// myrelay 面板数据模型（模板 + 多实例）

export interface StatsSummary {
  total_requests: number;
  success_count: number;
  error_count: number;
  success_rate: number;
}

export interface TrendPoint {
  minute: string;
  requests: number;
  success: number;
  errors: number;
}

export interface TemplateInfo {
  name: string;
  type: string;
  upstream: string;
  models: string[];
}

export interface InstanceInfo {
  id: string;
  template: string;
  name: string;
  enabled: boolean;
  proxy: string;
  apiKey: string;
  health: { cooldownLeftMs: number; fails: number } | null;
}

export interface ConfigResponse {
  templates: TemplateInfo[];
  instances: InstanceInfo[];
  models: Array<{ id: string; object: string; owned_by: string }>;
  stickyCount: number;
}
