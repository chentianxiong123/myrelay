// myrelay 面板数据模型（模板 + 多实例）

export interface StatusBlocksResponse {
  blocks: StatusBlock[];
  blockMs: number;
  blockCount: number;
  blockMinutes: number;
}

export interface SettingsStats {
  blockCount: number;
  blockMinutes: number;
  blockMs: number;
}

export interface SettingsInfo {
  bind?: string;
  port?: number;
  strategy?: 'sticky' | 'round-robin';
  cooldownMs?: number;
  quotaCooldownMs?: number;
  cooldownStrategy?: 'linear' | 'exponential';
  cooldownMaxMs?: number;
  stats?: SettingsStats;
}

export interface StatusBlock {
  state: 'idle' | 'success' | 'failure' | 'mixed';
  success: number;
  failure: number;
  start: number;
}

export interface StatsSummary {
  total_requests: number;
  success_count: number;
  error_count: number;
  success_rate: number;
}

/** 供应商状态（cpa ProviderStats 风格） */
export interface ProviderStat {
  name: string;
  status: 'healthy' | 'cooldown' | 'error';
  total_requests: number;
  error_rate: number;
  errors: number;
}

export interface CredentialField {
  key: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  secret?: boolean;
  /** 控件类型：text（默认）/ password / select / boolean */
  type?: "text" | "password" | "select" | "boolean";
  /** type=select 时的选项 */
  options?: { value: string; label: string }[];
  /** 字段下方的小字提示 */
  help?: string;
  /** 面板按钮：调后端 action 端点，把返回的字段写回 draft */
  action?: {
    name: string;
    label: string;
    targetField?: string;
    uses?: string[];
  };
}

export interface TemplateInfo {
  name: string;
  type: string;
  upstream: string;
  models: string[];
  /** 该上游需要的凭据字段（特化表单） */
  fields?: CredentialField[];
  /** 获取密钥页面 */
  keyUrl?: string;
  /** 该上游免密钥即可用（后端声明，别在前端硬编码供应商名） */
  noKeyRequired?: boolean;
  cooldownMs?: number;
  quotaCooldownMs?: number;
  cooldownStrategy?: 'fixed' | 'linear' | 'exponential';
  /** 成长中心动作声明（签到 / 积分 / 额度 / 任务领奖） */
  actions?: Array<{
    name: string
    label: string
    group?: string
    mutating?: boolean
    params?: Array<{ key: string; label: string; placeholder?: string }>
  }>
}

export interface InstanceInfo {
  /** 该实例所属模板已配置的模型清单 */
  templateModels?: string[];
  id: string;
  template: string;
  name: string;
  enabled: boolean;
  proxy: string;
  apiKey: string;
  /** 引用的命名代理池名（空 = 直连） */
  proxyPool?: string;
  /** 该实例禁用的模型（空 = 全部开放） */
  disabledModels?: string[];
  health: { cooldownLeftMs: number; fails: number } | null;
  /** 实例级成功/失败计数（内存，重启不清零） */
  stats?: { success: number; failure: number; total: number; error_rate: number; status: 'healthy' | 'degraded' | 'error' | 'idle' };
}

export interface ConfigResponse {
  /** 本站鉴权状态 */
  gatewayAuth?: { enabled: boolean; keyCount: number };
  settings?: SettingsInfo;
  templates: TemplateInfo[];
  instances: InstanceInfo[];
  models: Array<{ id: string; object: string; owned_by: string }>;
  /** 去重后的模型数（默认模板的裸名别名不重复计数） */
  modelCount?: number;
  /** 面板「测试模型」默认发送的话 */
  testPrompt?: string;
  /** 逐实例模型开关（面板用） */
  perInstance: Array<{
    instanceId: string;
    instanceName: string;
    template: string;
    models: Array<{ id: string; enabled: boolean }>;
  }>;
  stickyCount: number;

}

