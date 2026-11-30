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

/** 供应商状态（cpa ProviderStats 风格） */
export interface ProviderStat {
  name: string;
  status: 'healthy' | 'cooldown' | 'error';
  total_requests: number;
  error_rate: number;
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
  /** 全部模型 + 启用状态（面板用） */
  modelStates: Array<{ id: string; enabled: boolean }>;
  stickyCount: number;
}

export interface ModelState { id: string; enabled: boolean }
