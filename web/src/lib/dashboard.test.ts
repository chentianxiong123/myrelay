import { describe, expect, it } from 'vitest'
import { axisMax, bucketStartLabel, formatHeadline, toneForSuccessRate, verdictFor, windowLabel } from './dashboard'

describe('dashboard 纯逻辑', () => {
  it('判词：离线/静候流量/波动/平稳', () => {
    expect(verdictFor({ connected: false, total: 0, successRate: null })).toMatchObject({ label: '等待连接', tone: 'idle' })
    expect(verdictFor({ connected: true, total: 0, successRate: null })).toMatchObject({ label: '静候流量', tone: 'idle' })
    expect(verdictFor({ connected: true, total: 10, successRate: 99 })).toMatchObject({ label: '运行平稳', tone: 'good' })
    expect(verdictFor({ connected: true, total: 10, successRate: 90 })).toMatchObject({ label: '略有波动', tone: 'warning' })
    expect(verdictFor({ connected: true, total: 10, successRate: 50 })).toMatchObject({ label: '需要留意', tone: 'critical' })
  })

  it('成功率映射到 meter 强弱', () => {
    expect(toneForSuccessRate(null)).toBe('idle')
    expect(toneForSuccessRate(95)).toBe('good')
    expect(toneForSuccessRate(80)).toBe('warning')
    expect(toneForSuccessRate(79.9)).toBe('critical')
  })

  it('窗口文案不吃死 20×10', () => {
    expect(windowLabel(10)).toBe('近 10 分钟')
    expect(windowLabel(30)).toBe('近 30 分钟')
    expect(windowLabel(180)).toBe('近 3 小时')
    expect(windowLabel(200)).toBe('近 3 小时 20 分')
    expect(windowLabel(0)).toBe('暂无流量')
  })

  it('纵轴刻度取整且不会离峰值太远', () => {
    expect(axisMax(112, 4)).toBe(120)
    expect(axisMax(0, 4)).toBeGreaterThan(0)
    expect(axisMax(53, 4)).toBe(60)
  })

  it('大数字低于 1 万，之后走压缩/千分位', () => {
    expect(formatHeadline(999)).toBe('999')
    expect(formatHeadline(12345)).toBe('12,345')
    expect(formatHeadline(123456)).toBe('123K')
    expect(formatHeadline(1500000)).toBe('1.5M')
  })

  it('桶标签优先本地时钟', () => {
    const local = new Date(2026, 0, 2, 9, 5).getTime()
    expect(bucketStartLabel(local, 19, 20, 10)).toBe('09:05')
    expect(bucketStartLabel(undefined, 0, 20, 10)).toBe('-200m')
  })
})