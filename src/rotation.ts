/**
 * 模型轮换 + 黏性限制。照 9router `open-sse/services/combo.js` 移植。
 *
 * 语义：stickyLimit = N 表示"同一个模型连续服务 N 个请求，然后前进到下一个"。
 *   N=1 → 每请求都换（纯 round-robin）
 *   N=3 → 同一模型扛 3 个请求再轮换
 *
 * 注意这是**全局按 combo 名计数**，不是按会话。按会话的黏性在 gateway.ts（sticky pin）。
 */

interface RotationState {
  index: number;
  consecutiveUseCount: number;
}

const comboRotationState = new Map<string, RotationState>();

export function normalizeStickyLimit(stickyLimit: unknown): number {
  const parsed = Number.parseInt(String(stickyLimit), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function rotateModelsFromIndex(models: string[], currentIndex: number): string[] {
  const rotated = [...models];
  for (let i = 0; i < currentIndex; i++) {
    rotated.push(rotated.shift()!);
  }
  return rotated;
}

/**
 * 按策略取轮换后的模型顺序。
 *
 * @param models       候选模型
 * @param comboName    轮换状态的作用域（同 combo 共享计数器）
 * @param strategy     "fallback" | "round-robin"
 * @param stickyLimit  同一模型连续服务几个请求后前进；默认 1
 */
export function getRotatedModels(
  models: string[],
  comboName: string,
  strategy: string,
  stickyLimit = 1,
): string[] {
  if (!models || models.length <= 1 || strategy !== "round-robin") {
    return models;
  }

  const rotationKey = comboName || "__default__";
  const normalizedStickyLimit = normalizeStickyLimit(stickyLimit);
  const existingState = comboRotationState.get(rotationKey);
  const state: RotationState =
    typeof existingState === "number"
      ? { index: existingState, consecutiveUseCount: 0 }
      : existingState ?? { index: 0, consecutiveUseCount: 0 };

  const currentIndex = state.index % models.length;
  const rotatedModels = rotateModelsFromIndex(models, currentIndex);
  const nextUseCount = state.consecutiveUseCount + 1;

  if (nextUseCount >= normalizedStickyLimit) {
    comboRotationState.set(rotationKey, {
      index: (currentIndex + 1) % models.length,
      consecutiveUseCount: 0,
    });
  } else {
    comboRotationState.set(rotationKey, {
      index: currentIndex,
      consecutiveUseCount: nextUseCount,
    });
  }

  return rotatedModels;
}

/** 配置变更时重置轮换状态。传 comboName 只清一个，不传全清。 */
export function resetComboRotation(comboName?: string): void {
  if (comboName) comboRotationState.delete(comboName);
  else comboRotationState.clear();
}

export function __testableState(): Map<string, RotationState> {
  return comboRotationState;
}