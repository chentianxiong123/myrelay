import type { ConfigResponse, InstanceInfo, TemplateInfo } from './types'

export type TemplateStatus = 'healthy' | 'attention' | 'idle'
export type TemplateFilter = 'active' | 'all' | 'attention'
export type InstanceFilter = 'all' | 'enabled' | 'disabled' | 'attention'

export interface TemplateSummary {
  template: TemplateInfo
  instances: InstanceInfo[]
  enabled: InstanceInfo[]
  ready: number
  attention: number
  disabled: number
  modelCount: number
  status: TemplateStatus
}

/** 与旧卡片页保持一致：免密钥上游恒就绪，其余有 key 或代理即视为已配置。 */
export function isInstanceConfigured(instance: InstanceInfo, template: TemplateInfo | undefined): boolean {
  if (template?.noKeyRequired) return true
  return !!(instance.apiKey || instance.proxy)
}

export function isInstanceCooling(instance: InstanceInfo): boolean {
  return (instance.health?.cooldownLeftMs ?? 0) > 0
}

/** 启用但未配置、冷却中或统计异常的实例，需要用户关注。 */
export function instanceNeedsAttention(instance: InstanceInfo, template: TemplateInfo | undefined): boolean {
  if (instance.enabled !== true) return false
  return !isInstanceConfigured(instance, template)
    || isInstanceCooling(instance)
    || instance.stats?.status === 'error'
    || instance.stats?.status === 'degraded'
}

export function summarizeTemplates(cfg: ConfigResponse): TemplateSummary[] {
  return cfg.templates.map(template => {
    const instances = cfg.instances.filter(i => i.template === template.name)
    const enabled = instances.filter(i => i.enabled === true)
    const attention = enabled.filter(i => instanceNeedsAttention(i, template)).length
    const ready = enabled.length - attention
    return {
      template,
      instances,
      enabled,
      ready,
      attention,
      disabled: instances.length - enabled.length,
      modelCount: template.models.length,
      status: attention > 0 ? 'attention' : enabled.length > 0 ? 'healthy' : 'idle',
    }
  })
}

function matches(text: string, query: string): boolean {
  return text.toLowerCase().includes(query)
}

/** 模板总览筛选：filter 可选 all/active/attention，异常优先排列（前端默认 all）。 */
export function filterTemplateSummaries(
  summaries: TemplateSummary[],
  query: string,
  filter: TemplateFilter,
): TemplateSummary[] {
  const q = query.trim().toLowerCase()
  return summaries
    .filter(summary => {
      if (filter === 'active' && summary.enabled.length === 0) return false
      if (filter === 'attention' && summary.attention === 0) return false
      if (!q) return true
      return matches(summary.template.name, q)
        || matches(summary.template.upstream, q)
        || summary.instances.some(i => matches(i.name || i.id, q) || matches(i.id, q))
    })
    .sort((a, b) => {
      if (a.attention !== b.attention) return b.attention - a.attention
      if (a.enabled.length !== b.enabled.length) return b.enabled.length - a.enabled.length
      return a.template.name.localeCompare(b.template.name)
    })
}

/** 模板内实例筛选：异常优先，其次启用，最后按名称。 */
export function filterInstances(
  instances: InstanceInfo[],
  template: TemplateInfo | undefined,
  query: string,
  filter: InstanceFilter,
): InstanceInfo[] {
  const q = query.trim().toLowerCase()
  return instances
    .filter(instance => {
      if (filter === 'enabled' && instance.enabled !== true) return false
      if (filter === 'disabled' && instance.enabled === true) return false
      if (filter === 'attention' && !instanceNeedsAttention(instance, template)) return false
      if (!q) return true
      return matches(instance.name || instance.id, q)
        || matches(instance.id, q)
        || matches(instance.proxy || '', q)
    })
    .sort((a, b) => {
      const aa = instanceNeedsAttention(a, template)
      const ba = instanceNeedsAttention(b, template)
      if (aa !== ba) return ba ? 1 : -1
      if ((a.enabled === true) !== (b.enabled === true)) return a.enabled === true ? -1 : 1
      return (a.name || a.id).localeCompare(b.name || b.id)
    })
}

export function openModelCount(instance: InstanceInfo, template: TemplateInfo | undefined): number {
  const disabled = new Set(instance.disabledModels ?? [])
  return (template?.models ?? []).filter(model => !disabled.has(model)).length
}
