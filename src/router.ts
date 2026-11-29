import type { Provider } from "./provider.ts";
import { getRotatedModels, resetComboRotation } from "./rotation.ts";

export interface Resolved {
  provider: Provider;
  model: string;
  /** 完整对外模型 id */
  publicId: string;
}

/**
 * 模型路由：`provider/model` 显式指定；裸模型名走默认 provider。
 *
 * strategy="round-robin" 时默认 provider 的模型按 stickyLimit 黏性轮换。
 */
export class Router {
  constructor(
    public providers: Map<string, Provider>,
    public defaultName: string,
    public strategy: string = "fallback",
    public stickyLimit = 1,
  ) {}

  resolve(model: string): Resolved | null {
    if (model.includes("/")) {
      const i = model.indexOf("/");
      const name = model.slice(0, i);
      const m = model.slice(i + 1);
      const p = this.providers.get(name);
      return p ? { provider: p, model: m, publicId: model } : null;
    }
    const p = this.providers.get(this.defaultName);
    if (!p) return null;
    return { provider: p, model, publicId: model };
  }

  /** 默认 provider 的模型顺序（受轮换影响）。 */
  defaultModelOrder(): string[] {
    const p = this.providers.get(this.defaultName);
    if (!p) return [];
    const models = p.models();
    return getRotatedModels(models, this.defaultName, this.strategy, this.stickyLimit);
  }

  /** 显式 provider 的模型顺序。 */
  providerModelOrder(name: string): string[] {
    const p = this.providers.get(name);
    if (!p) return [];
    return getRotatedModels(p.models(), name, this.strategy, this.stickyLimit);
  }

  /** /v1/models 的返回体。 */
  modelList(): { id: string; object: string; owned_by: string }[] {
    const out: { id: string; object: string; owned_by: string }[] = [];
    for (const [pname, p] of this.providers) {
      for (const m of p.models()) {
        out.push({ id: `${pname}/${m}`, object: "model", owned_by: pname });
        if (pname === this.defaultName) {
          out.push({ id: m, object: "model", owned_by: pname });
        }
      }
    }
    return out;
  }

  /** 配置变更时重置轮换状态。 */
  resetRotation(comboName?: string): void {
    resetComboRotation(comboName);
  }
}