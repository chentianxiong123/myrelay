/**
 * provider 统一日志。
 *
 * 原来 codebuddy / codex / cursor / dumate / opencodezen / qoder / trae
 * 七个文件各抄了一份逐字相同的 log()，只有 tag 不同 —— 抽到这里。
 *
 * 输出格式不变：
 *   [HH:MM:SS] [tag] ...
 *
 * 注意：走 console.log（supervisor stdout），**不进**面板的 requests / system log。
 * 面板的系统日志由 src/monitor.ts 单独写 logs/system.log。
 */
export function providerLog(tag: string): (...a: unknown[]) => void {
  return (...a: unknown[]): void => {
    console.log(`[${new Date().toISOString().slice(11, 19)}] [${tag}]`, ...a);
  };
}
