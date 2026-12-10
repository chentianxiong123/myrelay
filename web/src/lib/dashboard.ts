/**
 * 仪表盘纯逻辑（照 refproject 的 dashboard/utils.ts 思路，不带 JSX，方便测）。
 * 重点：文案和刻度是「算出来的」，不要把窗口写成 20×10 分钟。
 */

export type MeterTone = 'good' | 'warning' | 'critical' | 'idle';

export interface VerdictInput {
  connected: boolean;
  total: number;
  successRate: number | null;
}

export interface Verdict {
  label: string;
  tone: MeterTone;
}

/** 成功率 → 严重度。数值本身始终可见，颜色只是辅助通道。 */
export function toneForSuccessRate(rate: number | null): MeterTone {
  if (rate === null) return 'idle';
  if (rate >= 95) return 'good';
  if (rate >= 80) return 'warning';
  return 'critical';
}

/** 顶部大字判词：没有请求不会假装“很好”，断连也不会报百分比。 */
export function verdictFor({ connected, total, successRate }: VerdictInput): Verdict {
  if (!connected) return { label: '等待连接', tone: 'idle' };
  if (total === 0 || successRate === null) return { label: '静候流量', tone: 'idle' };
  if (successRate >= 95) return { label: '运行平稳', tone: 'good' };
  if (successRate >= 80) return { label: '略有波动', tone: 'warning' };
  return { label: '需要留意', tone: 'critical' };
}

/** 窗口分钟数拆成 时/分，标题和说明复用。 */
export function splitWindowMinutes(totalMinutes: number): { hours: number; minutes: number } {
  const safe = Math.max(0, Math.round(totalMinutes));
  return { hours: Math.floor(safe / 60), minutes: safe % 60 };
}

/** 近 3 小时 20 分 / 近 200 分钟，避免出现 “近 3 小时 0 分”。t 可选：渲染层传翻译函数。 */
export function windowLabel(totalMinutes: number, t?: (s: string) => string): string {
  const tr = t ?? ((s: string) => s)
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return tr('暂无流量')
  const { hours, minutes } = splitWindowMinutes(totalMinutes)
  if (hours === 0) return `${tr('近')} ${minutes} ${tr('分钟')}`
  if (minutes === 0) return `${tr('近')} ${hours} ${tr('小时')}`
  return `${tr('近')} ${hours} ${tr('小时')} ${minutes} ${tr('分')}`
}

/** 易读刻度阶梯：比 1/2/5 更细，避免峰值 112 被抬到 200。 */
const STEP_LADDER = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;

export function niceCeil(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = STEP_LADDER.find(candidate => normalized <= candidate) ?? 10;
  return step * magnitude;
}

/**
 * 纵轴上限：先把「刻度间距」取整，再乘间隔数。
 * 这样每条网格线都落在整数上，且上限不会远高于峰值。
 */
export function axisMax(peak: number, intervals: number): number {
  if (!Number.isFinite(peak) || peak <= 0 || intervals <= 0) {
    return Math.max(1, Number.isFinite(intervals) ? intervals : 1);
  }
  const step = Math.max(1, Math.ceil(niceCeil(peak / intervals)));
  return step * intervals;
}

/** 桶标签直接用后端给的起点；缺省才用当前配置反推。 */
export function bucketStartLabel(start: number | undefined, index: number, count: number, blockMinutes: number): string {
  if (start) {
    const d = new Date(start);
    if (!Number.isNaN(d.getTime())) {
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
  }
  const minutesAgo = (count - index) * blockMinutes;
  return `-${minutesAgo}m`;
}

/** 大数字：六位以内千分位，再往上压缩，避免撑破排版。 */
export function formatHeadline(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  if (value < 10000) return String(Math.round(value));
  if (value < 100000) return Math.round(value).toLocaleString('en-US');
  if (value < 1000000) return `${Math.round(value / 1000)}K`;
  return `${Math.round(value / 100000) / 10}M`;
}