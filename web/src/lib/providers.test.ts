import { describe, expect, it } from 'vitest'
import type { ConfigResponse, InstanceInfo, TemplateInfo } from './types'
import {
  filterInstances,
  filterTemplateSummaries,
  openModelCount,
  summarizeTemplates,
} from './providers'

const template = (name: string, models = ['m1', 'm2']): TemplateInfo => ({
  name,
  type: 'openai',
  tier: 'free',
  upstream: `https://${name}.example/v1`,
  models,
})

const instance = (id: string, templateName: string, patch: Partial<InstanceInfo> = {}): InstanceInfo => ({
  id,
  template: templateName,
  name: id,
  enabled: true,
  proxy: '',
  apiKey: 'key',
  health: null,
  ...patch,
})

const config = (): ConfigResponse => ({
  templates: [template('alpha'), template('beta'), template('gamma')],
  instances: [
    instance('alpha-1', 'alpha'),
    instance('alpha-2', 'alpha', { enabled: false }),
    instance('beta-1', 'beta', { apiKey: '' }),
    instance('gamma-1', 'gamma', { enabled: false }),
  ],
  models: [],
  perInstance: [],
  stickyCount: 0,
})

describe('供应商总览聚合', () => {
  it('统计启用、就绪、异常、停用和模型数', () => {
    const list = summarizeTemplates(config())
    expect(list.find(x => x.template.name === 'alpha')).toMatchObject({
      ready: 1, attention: 0, disabled: 1, modelCount: 2, status: 'healthy',
    })
    expect(list.find(x => x.template.name === 'alpha')?.enabled.map(i => i.id)).toEqual(['alpha-1'])
    expect(list.find(x => x.template.name === 'beta')).toMatchObject({
      ready: 0, attention: 1, disabled: 0, status: 'attention',
    })
    expect(list.find(x => x.template.name === 'gamma')).toMatchObject({
      ready: 0, attention: 0, disabled: 1, status: 'idle',
    })
  })

  it('默认只显示有启用实例的模板，异常优先', () => {
    const list = filterTemplateSummaries(summarizeTemplates(config()), '', 'active')
    expect(list.map(x => x.template.name)).toEqual(['beta', 'alpha'])
  })

  it('全部模式包含停用模板，搜索匹配实例名', () => {
    const list = summarizeTemplates(config())
    expect(filterTemplateSummaries(list, '', 'all')).toHaveLength(3)
    expect(filterTemplateSummaries(list, 'alpha-2', 'all').map(x => x.template.name)).toEqual(['alpha'])
    expect(filterTemplateSummaries(list, 'gamma', 'attention')).toHaveLength(0)
  })
})

describe('实例列表筛选', () => {
  it('支持全部、启用、停用、异常', () => {
    const tpl = template('alpha')
    const instances = [
      instance('a-ok', 'alpha'),
      instance('b-bad', 'alpha', { apiKey: '' }),
      instance('c-off', 'alpha', { enabled: false }),
    ]
    expect(filterInstances(instances, tpl, '', 'all').map(i => i.id)).toEqual(['b-bad', 'a-ok', 'c-off'])
    expect(filterInstances(instances, tpl, '', 'enabled').map(i => i.id)).toEqual(['b-bad', 'a-ok'])
    expect(filterInstances(instances, tpl, '', 'disabled').map(i => i.id)).toEqual(['c-off'])
    expect(filterInstances(instances, tpl, '', 'attention').map(i => i.id)).toEqual(['b-bad'])
  })

  it('搜索名称、id 和代理', () => {
    const tpl = template('alpha')
    const instances = [
      instance('a-1', 'alpha', { name: '主力', proxy: 'socks5://127.0.0.1:1080' }),
      instance('b-2', 'alpha', { name: '备用' }),
    ]
    expect(filterInstances(instances, tpl, '主力', 'all').map(i => i.id)).toEqual(['a-1'])
    expect(filterInstances(instances, tpl, 'socks5', 'all').map(i => i.id)).toEqual(['a-1'])
  })

  it('开放模型数排除实例禁用项', () => {
    const tpl = template('alpha', ['m1', 'm2', 'm3'])
    expect(openModelCount(instance('a', 'alpha', { disabledModels: ['m2'] }), tpl)).toBe(2)
  })
})
