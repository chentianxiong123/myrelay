// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import Dashboard from './Dashboard'

/**
 * 面板轮询的负载回归测试。
 *
 * /api/config 的载荷 ~80 KB（含模型清单，服务端还要跑 modelList() / countDistinctModels()），
 * 而配置几乎不变 —— 曾经每 5 秒被重新拉一遍（≈1 MB/分钟）。现在它必须退出轮询热循环，
 * 只在首次加载 / 手动刷新 / 页面重新可见时按需取。
 *
 * 这个测试锁住两条不变量：
 *   1. 定时轮询只拉快数据（stats 三个端点），不拉 /api/config
 *   2. 快数据仍在按节奏刷新（别把「实时」修没了）
 */

const fetchMock = vi.fn()

/** 每个路径的响应体（形状够用即可，Dashboard 只读这几个字段） */
function respond(path: string): unknown {
  if (path.includes('/api/stats/summary')) {
    return {
      total_requests: 12, success: 10, failure: 2, success_rate: 83.3,
      avg_latency_ms: 120, p95_latency_ms: 300, uptime_seconds: 600,
      current_rpm: 1, current_tpm: 2,
    }
  }
  if (path.includes('/api/stats/providers')) return []
  if (path.includes('/api/stats/blocks')) return { blocks: [], blockCount: 20, blockMinutes: 10 }
  return {
    templates: [], instances: [], models: [], modelCount: 0,
    settings: { strategy: 'sticky', cooldownMs: 30000 },
  }
}

function pathsCalled(): string[] {
  return fetchMock.mock.calls.map(c => String(c[0]))
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: () => Promise.resolve(respond(String(url))),
    } as Response),
  )
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('面板轮询的负载', () => {
  it('定时轮询只拉快数据，/api/config 不进热循环', async () => {
    vi.useFakeTimers()
    render(<Dashboard />)

    // 首屏：快数据 + config 各取一次
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const initial = pathsCalled()
    expect(initial.filter(p => p.includes('/api/config'))).toHaveLength(1)
    expect(initial.some(p => p.includes('/api/stats/summary'))).toBe(true)

    // 再走 3 个轮询周期（5 秒 × 3 = 15 秒）
    fetchMock.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })

    const during = pathsCalled()
    expect(during.filter(p => p.includes('/api/config'))).toHaveLength(0)
    expect(during.filter(p => p.includes('/api/stats/summary')).length).toBeGreaterThanOrEqual(3)
    expect(during.filter(p => p.includes('/api/stats/providers')).length).toBeGreaterThanOrEqual(3)
    expect(during.filter(p => p.includes('/api/stats/blocks')).length).toBeGreaterThanOrEqual(3)
  })

  it('手动刷新会把 config 也重新拉一次', async () => {
    vi.useFakeTimers()
    const { getByText } = render(<Dashboard />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    fetchMock.mockClear()
    await act(async () => {
      getByText('刷新').click()
      await vi.advanceTimersByTimeAsync(0)
    })

    const calls = pathsCalled()
    expect(calls.filter(p => p.includes('/api/config'))).toHaveLength(1)
    expect(calls.some(p => p.includes('/api/stats/summary'))).toBe(true)
  })

  it('页面重新可见时补一次快数据；config 未过期则不重拉', async () => {
    vi.useFakeTimers()
    render(<Dashboard />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    fetchMock.mockClear()
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })

    const calls = pathsCalled()
    expect(calls.some(p => p.includes('/api/stats/summary'))).toBe(true)
    // config 的新鲜度上限是 60 秒，刚取过就不该再拉
    expect(calls.filter(p => p.includes('/api/config'))).toHaveLength(0)
  })
})
