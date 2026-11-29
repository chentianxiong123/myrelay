import type { Provider } from "./provider.ts";

export interface Resolved {
  provider: Provider;
  model: string;
  /** 完整对外模型 id */
  publicId: string;
}

/**
 * 模型路由：`provider/model` 显式指定；裸模型名走默认 provider。
 */
export class Router {
  constructor(
    public providers: Map<string, Provider>,
    public defaultName: string,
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
    return p ? { provider: p, model, publicId: model } : null;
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
}