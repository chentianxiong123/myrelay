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

/** 冷却规则链的一条规则（后端 CooldownRule 的前端镜像） */
export interface CooldownRule {
  /** 规则名，只用于展示 */
  name?: string;
  /** 命中这些 HTTP 状态码之一（空 = 不看状态码） */
  status?: number[];
  /** 错误文本包含其中任一子串（空 = 不看文本） */
  keywords?: string[];
  /** 连续失败次数达到该值才命中 */
  minFails?: number;
  /** 只对这些模板生效（空 = 所有模板） */
  templates?: string[];
  /** ban = 永久隔离（需人工解除） */
  action?: 'ban';
  /** 命中后的冷却时长（毫秒） */
  cooldownMs?: number;
  /** 命中后改用该退避策略 */
  strategy?: 'fixed' | 'linear' | 'exponential';
}

export interface SettingsInfo {
  bind?: string;
  port?: number;
  strategy?: 'sticky' | 'round-robin';
  cooldownMs?: number;
  quotaCooldownMs?: number;
  cooldownStrategy?: 'fixed' | 'linear' | 'exponential';
  cooldownMaxMs?: number;
  cooldownRules?: CooldownRule[];
  stats?: SettingsStats;
  sticky?: { persist?: boolean; ttlSeconds?: number; maxEntries?: number; requireSession?: boolean };
  dailyTest?: { enabled?: boolean; hour?: number; minute?: number; concurrency?: number; prompt?: string };
  sessionMax?: number;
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
  /** 模板级使用说明（如 agnes 的 ECH 说明） */
  help?: string;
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
  exit?: string;
  /** 该实例禁用的模型（空 = 全部开放） */
  disabledModels?: string[];
  /** 被冷却规则链永久隔离（不参与路由，需人工解除） */
  banned?: boolean;
  /** 触发隔离的规则名 */
  banRule?: string;
  health: { cooldownLeftMs: number; fails: number; banned?: boolean; banRule?: string } | null;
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
  /** 出口表（透传自 config.json） */
  exits?: Record<string, { url: string; type?: string; isActive?: boolean; noProxy?: string }>;
  /** 代理池（透传自 config.json） */
  proxyPools?: Record<string, { exits: string[]; isActive?: boolean; strategy?: string; retryAttempts?: number; noProxy?: string }>;
  exitHealth?: Record<string, { cooldownLeftMs: number; fails: number }>;
  pairHealth?: Record<string, { cooldownLeftMs: number; fails: number }>;

}

